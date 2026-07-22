import { copyFile, cp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { performance } from "node:perf_hooks";
import { join, resolve } from "node:path";
import type { Browser } from "@playwright/test";

import {
  compileDuration,
  countDuplicateTrpcPaths,
  describeError,
  normalizeTrpcPath,
  parseCookiePair,
  parseDuration,
  processTerminationTarget,
  requestTiming,
  summarize,
  validateBrowserMeasurement,
  validateHmrMeasurement,
  validateRouteMeasurement,
} from "./dev-benchmark-lib.mts";
import { createProcessTreeMemorySampler } from "./process-memory.mts";
import type { ProcessTreeMemory } from "./process-memory.mts";

type RouteMeasurement = {
  status: number;
  finalUrl: string;
  redirects: Array<{ status: number; location: string }>;
  durationMs: number;
  serverTiming: string | null;
  location: string | null;
  middlewareRewrite: string | null;
  serverRequestMs: number | null;
  applicationMs: number | null;
  frameworkMs: number | null;
  proxyCompileMs: number | null;
  routeCompileMs: number | null;
  routeCompileSource: "explicit" | "next-framework" | null;
};

type BrowserMeasurement = {
  responseStatus: number | null;
  finalUrl: string | null;
  responseMs: number;
  domContentLoadedMs: number;
  boardHydratedMs: number | null;
  firstInteractionMs: number | null;
  resourceCount: number;
  decodedBytes: number;
  largestResources: Array<{
    name: string;
    initiatorType: string;
    decodedBytes: number;
    transferBytes: number;
    durationMs: number;
  }>;
  longTaskCount: number;
  longTaskDurationMs: number;
  trpcRequestCount: number;
  trpcDuplicateRequestCount: number;
  trpcDurationMs: number;
  trpcIdleMs: number | null;
  error?: string;
};

type ScenarioMeasurement = {
  iteration: number;
  cache: "cold" | "warm" | "restart";
  startup: {
    reportedReadyMs: number;
    wallReadyMs: number;
    readinessProbeMs: number;
  };
  coldRoute?: RouteMeasurement;
  warmRoute?: RouteMeasurement;
  browser?: BrowserMeasurement;
  diagnostics: string[];
  memory: ProcessTreeMemory | null;
  serverLogPath: string;
};

type HmrMeasurement = {
  iteration: number;
  file: string;
  editToReadyMs: number | null;
  error?: string;
};

const root = resolve(import.meta.dirname, "../..");
const appDir = join(root, "apps", "nextjs");
const benchmarkDistDir = process.env.DEV_BENCHMARK_DIST_DIR ?? ".next-benchmark";
const nextOutputDir = resolve(appDir, benchmarkDistDir);
if (!nextOutputDir.startsWith(`${appDir}/`)) {
  throw new Error(`DEV_BENCHMARK_DIST_DIR must stay inside ${appDir}`);
}
const devOutputDir = join(nextOutputDir, "dev");
const outputDir = resolve(process.env.DEV_BENCHMARK_OUTPUT_DIR ?? join(root, "benchmark-results", "dev"));
const argv = new Set(process.argv.slice(2));
const iterations = Math.max(1, Number(process.env.DEV_BENCHMARK_ITERATIONS ?? 7));
const nextVersion = process.env.DEV_BENCHMARK_NEXT_VERSION ?? "workspace";
const nextBinOverride = process.env.DEV_BENCHMARK_NEXT_BIN;
const workspaceNextVersion = JSON.parse(await readFile(join(root, "node_modules", "next", "package.json"), "utf8"))
  .version as string;
const useWorkspaceNext = nextVersion === "workspace" || nextVersion === workspaceNextVersion;
const typescriptMode = process.env.DEV_BENCHMARK_TYPESCRIPT_MODE ?? "ts7";
const useTypeScriptCli = process.env.DEV_BENCHMARK_NEXT_USE_TYPESCRIPT_CLI !== "false";
const port = Number(process.env.DEV_BENCHMARK_PORT ?? 3142);
const url = process.env.DEV_BENCHMARK_URL ?? `http://127.0.0.1:${port}/api/health/ready`;
const readinessUrl = process.env.DEV_BENCHMARK_READINESS_URL ?? `http://127.0.0.1:${port}/api/health/ready`;
const expectedStatus = Number(process.env.DEV_BENCHMARK_EXPECTED_STATUS ?? 200);
const boardBenchmarkConfigured = process.env.DEV_BENCHMARK_BOARD_URL !== undefined;
const browserTarget = process.env.DEV_BENCHMARK_BOARD_URL ?? url;
const startServer = !argv.has("--no-start");
const runBrowser = argv.has("--browser") || process.env.DEV_BENCHMARK_BROWSER === "true";
const runHmr = argv.has("--hmr") || process.env.DEV_BENCHMARK_HMR === "true";
const cpuProfile = argv.has("--cpu-prof") || process.env.DEV_BENCHMARK_CPU_PROF === "true";
const turbopackTracing = argv.has("--trace") || process.env.DEV_BENCHMARK_TURBOPACK_TRACING === "true";
const hmrFile = process.env.DEV_BENCHMARK_HMR_FILE ? resolve(root, process.env.DEV_BENCHMARK_HMR_FILE) : null;
const benchmarkCookie = process.env.DEV_BENCHMARK_COOKIE;
const followRedirects = process.env.DEV_BENCHMARK_FOLLOW_REDIRECTS !== "false";
const interactiveSelector =
  process.env.DEV_BENCHMARK_INTERACTIVE_SELECTOR ?? '[data-homarr-dev-benchmark-interaction="search"]';
const boardSelector = process.env.DEV_BENCHMARK_BOARD_SELECTOR ?? "[data-homarr-dev-benchmark-board]";
const interactiveTimeoutMs = Number(process.env.DEV_BENCHMARK_INTERACTIVE_TIMEOUT_MS ?? 15_000);
const readySettleMs = Number(process.env.DEV_BENCHMARK_READY_SETTLE_MS ?? 500);
const startedAt = new Date().toISOString();

await mkdir(outputDir, { recursive: true });
if (!(await stat(join(root, ".env")).catch(() => null))) {
  await copyFile(join(root, ".env.example"), join(root, ".env"));
}

const sleep = (durationMs: number) => new Promise((resolveSleep) => setTimeout(resolveSleep, durationMs));

const routeValidation = (measurement: RouteMeasurement, label: string, requireCompileEvidence: boolean) => {
  const errors = validateRouteMeasurement(measurement, { label, requireCompileEvidence, expectedStatus });
  if (errors.length > 0) throw new Error(errors.join("; "));
};

const collectFiles = async (directory: string, suffixes: string[], result: string[] = []) => {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return result;
  }

  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      await collectFiles(path, suffixes, result);
    } else if (suffixes.some((suffix) => entry.name.endsWith(suffix))) {
      result.push(path);
    }
  }
  return result;
};

const copyDiagnostics = async (label: string) => {
  const artifactDir = join(outputDir, "artifacts", label);
  await mkdir(artifactDir, { recursive: true });
  const paths = await collectFiles(nextOutputDir, [".cpuprofile", "trace-turbopack"]);
  const copied: string[] = [];

  for (const source of paths) {
    const destination = join(artifactDir, source.slice(nextOutputDir.length).replaceAll("/", "_"));
    try {
      const sourceStats = await stat(source);
      await cp(source, destination, { recursive: sourceStats.isDirectory() });
      copied.push(destination);
    } catch {
      // A profile may still be being closed when the dev server exits.
    }
  }

  const tracePath = join(devOutputDir, "trace-turbopack");
  try {
    await stat(tracePath);
    if (!paths.includes(tracePath)) copied.push(tracePath);
  } catch {
    // Tracing is best effort and only exists after a traced request.
  }

  return copied;
};

const clearDevCache = async () => {
  // This is deliberately limited to Next's generated dev output. It never
  // touches the workspace, node_modules, or user data.
  await rm(devOutputDir, { recursive: true, force: true });
};

const fetchRoute = async (targetUrl: string, serverOutput: () => string): Promise<RouteMeasurement> => {
  const outputBefore = serverOutput();
  const started = performance.now();
  const redirects: Array<{ status: number; location: string }> = [];
  let currentUrl = targetUrl;
  let cookie = benchmarkCookie;
  let response: Response | undefined;

  for (let attempt = 0; attempt <= 10; attempt += 1) {
    response = await fetch(currentUrl, {
      redirect: "manual",
      headers: cookie ? { cookie } : undefined,
    });

    const setCookies = response.headers.getSetCookie();
    if (setCookies.length > 0) {
      const cookies = new Map(
        (cookie ?? "")
          .split(";")
          .map((entry) => entry.trim())
          .filter(Boolean)
          .map(parseCookiePair)
          .filter((entry): entry is [string, string] => entry !== null),
      );
      for (const setCookie of setCookies) {
        const [entry] = setCookie.split(";", 1);
        const cookiePair = entry ? parseCookiePair(entry) : null;
        if (cookiePair) cookies.set(...cookiePair);
      }
      cookie = [...cookies].map(([name, value]) => `${name}=${value}`).join("; ");
    }

    const location = response.headers.get("location");
    const isRedirect = response.status >= 300 && response.status < 400 && location !== null;
    if (!followRedirects || !isRedirect) break;
    redirects.push({ status: response.status, location });
    if (attempt === 10) {
      throw new Error(
        `redirect limit exceeded: ${redirects
          .map(({ status, location: redirectLocation }) => `${status} ${redirectLocation}`)
          .join(" -> ")}`,
      );
    }
    currentUrl = new URL(location, currentUrl).href;
  }

  if (!response) throw new Error("route request did not produce a response");
  await response.arrayBuffer();
  const durationMs = Math.round(performance.now() - started);
  // Next writes the request timing line after the response has been flushed.
  // Poll briefly so the benchmark does not mistake stream scheduling for a
  // missing compilation event. This wait is outside the client timing above.
  let outputAfter = serverOutput().slice(outputBefore.length);
  let timing = requestTiming(outputAfter, currentUrl) ?? requestTiming(outputAfter, targetUrl);
  for (let attempt = 0; timing === null && attempt < 40; attempt += 1) {
    await sleep(25);
    outputAfter = serverOutput().slice(outputBefore.length);
    timing = requestTiming(outputAfter, currentUrl) ?? requestTiming(outputAfter, targetUrl);
  }
  const routeTarget = new URL(currentUrl).pathname || "/";
  const explicitRouteCompileMs = compileDuration(outputAfter, routeTarget);
  const routeCompileMs = explicitRouteCompileMs ?? timing?.frameworkMs ?? null;

  return {
    status: response.status,
    finalUrl: currentUrl,
    redirects,
    durationMs,
    serverTiming: response.headers.get("server-timing"),
    location: response.headers.get("location"),
    middlewareRewrite: response.headers.get("x-middleware-rewrite"),
    serverRequestMs: timing?.totalMs ?? null,
    applicationMs: timing?.applicationMs ?? null,
    frameworkMs: timing?.frameworkMs ?? null,
    proxyCompileMs: timing?.proxyMs ?? compileDuration(outputAfter, "proxy"),
    routeCompileMs,
    routeCompileSource:
      explicitRouteCompileMs !== null ? "explicit" : timing?.frameworkMs !== null ? "next-framework" : null,
  };
};

const startNextDev = async (options: { clean: boolean; profileLabel: string }) => {
  if (options.clean) await clearDevCache();

  const nextBin = nextBinOverride ?? join(root, "node_modules", "next", "dist", "bin", "next");
  const command = join(root, "node_modules", ".bin", "dotenv");
  const args =
    useWorkspaceNext || nextBinOverride
      ? ["-e", "../../.env", "--", process.execPath, nextBin, "dev"]
      : [
          "-e",
          "../../.env",
          "--",
          "pnpm",
          "dlx",
          "--package",
          `next@${nextVersion}`,
          ...(typescriptMode === "ts7" ? ["--package", "typescript@7.0.2"] : []),
          "next",
          "dev",
        ];
  // Keep Next's default host. Forcing 127.0.0.1 makes next-intl's localhost
  // rewrite look cross-origin to Auth.js and can create a synthetic login loop.
  args.push("--port", String(port));
  if (cpuProfile) args.push("--experimental-cpu-prof");

  let serverOutput = "";
  const server = spawn(command, args, {
    cwd: appDir,
    detached: process.platform !== "win32",
    env: {
      ...process.env,
      AUTH_PROVIDERS: process.env.AUTH_PROVIDERS ?? "credentials",
      SKIP_ENV_VALIDATION: "true",
      NEXT_TELEMETRY_DISABLED: "1",
      NEXT_TURBOPACK_TRACING: turbopackTracing ? "1" : undefined,
      HOMARR_EMBEDDED_SERVICES: "false",
      NEXT_PUBLIC_HOMARR_DEV_PERF: "true",
      NEXT_PUBLIC_HOMARR_TRPC_LOGGING: "false",
      NEXT_PUBLIC_HOMARR_QUERY_DEVTOOLS: "false",
      NEXT_PUBLIC_HOMARR_PERSIST_WIDGET_CACHE: "false",
      HOMARR_DEV_STRICT_MODE: process.env.DEV_BENCHMARK_STRICT_MODE ?? "true",
      HOMARR_SERVER_COMPONENTS_HMR_CACHE: process.env.DEV_BENCHMARK_SERVER_COMPONENTS_HMR_CACHE ?? "true",
      HOMARR_TURBOPACK_FS_CACHE: process.env.DEV_BENCHMARK_TURBOPACK_FS_CACHE ?? "true",
      HOMARR_USE_TYPESCRIPT_CLI: useTypeScriptCli ? "true" : "false",
      HOMARR_NEXT_DIST_DIR: benchmarkDistDir,
      HOMARR_TURBOPACK_MEMORY_EVICTION: process.env.DEV_BENCHMARK_TURBOPACK_MEMORY_EVICTION ?? "auto",
      HOMARR_TURBOPACK_PLUGIN_RUNTIME_STRATEGY: process.env.DEV_BENCHMARK_TURBOPACK_PLUGIN_RUNTIME_STRATEGY,
      DEV_BENCHMARK_PROFILE_LABEL: options.profileLabel,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const memorySampler =
    server.pid === undefined
      ? null
      : createProcessTreeMemorySampler(server.pid, Number(process.env.DEV_BENCHMARK_MEMORY_SAMPLE_INTERVAL_MS ?? 100));

  const started = performance.now();
  let reportedReadyMs: number;
  try {
    reportedReadyMs = await new Promise<number>((resolveReady, rejectReady) => {
      let settled = false;
      const resolveOnce = (value: number) => {
        if (settled) return;
        settled = true;
        resolveReady(value);
      };
      const rejectOnce = (error: Error) => {
        if (settled) return;
        settled = true;
        rejectReady(error);
      };
      const onOutput = (chunk: Buffer) => {
        const text = chunk.toString();
        serverOutput += text;
        process.stdout.write(text);
        const match = text.match(/Ready in ([\d.]+)\s*(ms|s)/i);
        if (match) resolveOnce(parseDuration(match[1] ?? "0", match[2]));
      };
      server.stdout?.on("data", onOutput);
      server.stderr?.on("data", onOutput);
      server.once("error", rejectOnce);
      server.once("exit", (code) => {
        if (!settled) {
          const tail = serverOutput.trim().slice(-2_000);
          rejectOnce(new Error(`next dev exited before ready (${code ?? "unknown"})${tail ? `: ${tail}` : ""}`));
        }
      });
    });
  } catch (error) {
    await memorySampler?.stop();
    await stopNextDev(server);
    throw error;
  }

  // Next can print `Ready` before its route watcher has finished publishing
  // the initial route manifest. Requesting immediately can produce a transient
  // 404 that disappears on the next request and corrupts cold-route results.
  if (readySettleMs > 0) await sleep(readySettleMs);

  let readinessProbeMs = 0;
  if (new URL(readinessUrl).pathname !== new URL(url).pathname) {
    const probeStarted = performance.now();
    const response = await fetch(readinessUrl, { redirect: "manual" });
    await response.arrayBuffer();
    readinessProbeMs = Math.round(performance.now() - probeStarted);
    if (response.status !== 200) {
      await stopNextDev(server);
      throw new Error(`readiness probe expected HTTP 200, received ${response.status}`);
    }
  }

  return {
    server,
    getOutput: () => serverOutput,
    memorySampler,
    startup: { reportedReadyMs, wallReadyMs: Math.round(performance.now() - started), readinessProbeMs },
  };
};

async function stopNextDev(server: ReturnType<typeof spawn>) {
  const pid = server.pid;
  const processGroupTarget = pid === undefined || pid === null ? null : processTerminationTarget(pid);
  if (processGroupTarget !== null && process.platform !== "win32") {
    try {
      process.kill(processGroupTarget, "SIGTERM");
    } catch {
      // The process group may already have exited.
    }
  } else if (server.exitCode === null) {
    server.kill("SIGTERM");
  }
  if (server.exitCode === null) {
    await new Promise<void>((resolveStop) => {
      const timeout = setTimeout(() => {
        if (processGroupTarget !== null && process.platform !== "win32") {
          try {
            process.kill(processGroupTarget, "SIGKILL");
          } catch {
            // The process group may already have exited.
          }
        } else {
          server.kill("SIGKILL");
        }
        resolveStop();
      }, 5_000);
      server.once("exit", () => {
        clearTimeout(timeout);
        resolveStop();
      });
    });
  }

  if (processGroupTarget !== null && process.platform !== "win32") {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      try {
        process.kill(processGroupTarget, 0);
      } catch {
        return;
      }
      await sleep(50);
    }
    try {
      process.kill(processGroupTarget, "SIGKILL");
    } catch {
      // The process group exited after the final check.
    }
  }
}

const runHmrIteration = async (iteration: number): Promise<HmrMeasurement> => {
  if (!hmrFile) {
    return {
      iteration,
      file: "not configured",
      editToReadyMs: null,
      error: "Set DEV_BENCHMARK_HMR_FILE to an explicit source file to run the opt-in HMR measurement.",
    };
  }

  const next = await startNextDev({ clean: true, profileLabel: `hmr-${iteration}` });
  let original: string | undefined;
  try {
    original = await readFile(hmrFile, "utf8");
    const initialRoute = await fetchRoute(url, next.getOutput);
    routeValidation(initialRoute, `HMR ${iteration} initial route`, true);
    const outputOffset = next.getOutput().length;
    const started = performance.now();
    await writeFile(hmrFile, `${original}\n// homarr dev benchmark ${Date.now()}\n`);

    const deadline = performance.now() + 30_000;
    while (performance.now() < deadline) {
      const output = next.getOutput().slice(outputOffset);
      if (/(?:fast refresh|compiled)/i.test(output)) {
        return {
          iteration,
          file: hmrFile,
          editToReadyMs: Math.round(performance.now() - started),
        };
      }
      await sleep(25);
    }

    return {
      iteration,
      file: hmrFile,
      editToReadyMs: null,
      error: "Next did not report a Fast Refresh/compile event within 30 seconds.",
    };
  } catch (error) {
    return {
      iteration,
      file: hmrFile,
      editToReadyMs: null,
      error: describeError(error),
    };
  } finally {
    if (original !== undefined) await writeFile(hmrFile, original);
    await next.memorySampler?.stop();
    await stopNextDev(next.server);
  }
};

const measureBrowser = async (targetUrl: string, options: { measureBoard: boolean }): Promise<BrowserMeasurement> => {
  let browser: Browser | undefined;

  try {
    const { chromium } = await import("@playwright/test");
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({
      storageState: process.env.DEV_BENCHMARK_STORAGE_STATE,
    });
    if (benchmarkCookie) {
      await context.addCookies(
        benchmarkCookie.split(";").flatMap((entry) => {
          const separator = entry.indexOf("=");
          if (separator < 1) return [];
          return [
            {
              name: entry.slice(0, separator).trim(),
              value: entry.slice(separator + 1).trim(),
              url: new URL(targetUrl).origin,
            },
          ];
        }),
      );
    }
    const page = await context.newPage();
    const trpcRequests: Array<{ url: string; started: number; durationMs?: number }> = [];
    const trpcDurations: number[] = [];
    let lastTrpcCompletedAt: number | null = null;

    page.on("request", (request) => {
      if (!request.url().includes("/api/trpc")) return;
      trpcRequests.push({ url: request.url(), started: performance.now() });
    });
    page.on("response", (response) => {
      if (!response.url().includes("/api/trpc")) return;
      const record = trpcRequests.findLast(
        (candidate) => candidate.url === response.request().url() && candidate.durationMs === undefined,
      );
      if (!record) return;
      const durationMs = performance.now() - record.started;
      record.durationMs = durationMs;
      trpcDurations.push(durationMs);
      lastTrpcCompletedAt = performance.now();
    });

    const started = performance.now();
    let responseMs: number | null = null;
    page.on("response", (pageResponse) => {
      if (pageResponse.url() === targetUrl && responseMs === null) {
        responseMs = Math.round(performance.now() - started);
      }
    });
    const response = await page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 120_000 });
    const domContentLoadedMs = Math.round(performance.now() - started);
    responseMs ??= response ? Math.round(domContentLoadedMs) : -1;

    let boardHydratedMs: number | null = null;
    if (options.measureBoard) {
      try {
        await page.waitForFunction(
          (selector) =>
            performance.getEntriesByName("homarr-board-hydrated").length > 0 ||
            Boolean(document.querySelector(selector)),
          boardSelector,
          { timeout: interactiveTimeoutMs },
        );
        boardHydratedMs = Math.round(performance.now() - started);
      } catch {
        // Board routes should report missing hydration as null rather than hiding it.
      }
    }

    let firstInteractionMs: number | null = null;
    if (options.measureBoard && interactiveSelector !== "none") {
      try {
        await page.locator(interactiveSelector).first().click({ timeout: interactiveTimeoutMs });
        if (interactiveSelector.includes("homarr-dev-benchmark-interaction")) {
          await page
            .locator("[data-homarr-dev-benchmark-spotlight]")
            .waitFor({ state: "visible", timeout: interactiveTimeoutMs });
        }
        firstInteractionMs = Math.round(performance.now() - started);
      } catch {
        // The interaction target is optional for non-board routes.
      }
    }

    await sleep(250);
    const browserData = await page.evaluate(() => {
      const resources = performance.getEntriesByType("resource").map((entry) => entry as PerformanceResourceTiming);
      const longTasks = performance.getEntriesByType("longtask");
      return {
        resources: resources.map((resource) => ({
          name: resource.name,
          initiatorType: resource.initiatorType,
          decodedBodySize: resource.decodedBodySize,
          transferSize: resource.transferSize,
          duration: resource.duration,
        })),
        longTaskCount: longTasks.length,
        longTaskDurationMs: longTasks.reduce((total, entry) => total + entry.duration, 0),
      };
    });
    const finalUrl = page.url();

    const trpcPaths = trpcRequests.map(({ url: requestUrl }) => normalizeTrpcPath(requestUrl));
    const idleMs =
      lastTrpcCompletedAt === null ? null : Math.round(Math.max(0, performance.now() - lastTrpcCompletedAt));

    return {
      responseStatus: response?.status() ?? null,
      finalUrl,
      responseMs,
      domContentLoadedMs,
      boardHydratedMs,
      firstInteractionMs,
      resourceCount: browserData.resources.length,
      decodedBytes: browserData.resources.reduce((total, resource) => total + resource.decodedBodySize, 0),
      largestResources: browserData.resources
        .toSorted((left, right) => right.decodedBodySize - left.decodedBodySize)
        .slice(0, 20)
        .map((resource) => ({
          name: resource.name,
          initiatorType: resource.initiatorType,
          decodedBytes: resource.decodedBodySize,
          transferBytes: resource.transferSize,
          durationMs: Math.round(resource.duration),
        })),
      longTaskCount: browserData.longTaskCount,
      longTaskDurationMs: Math.round(browserData.longTaskDurationMs),
      trpcRequestCount: trpcRequests.length,
      trpcDuplicateRequestCount: countDuplicateTrpcPaths(trpcPaths),
      trpcDurationMs: Math.round(trpcDurations.reduce((total, duration) => total + duration, 0)),
      trpcIdleMs: idleMs,
    };
  } catch (error) {
    return {
      responseStatus: null,
      finalUrl: null,
      responseMs: -1,
      domContentLoadedMs: -1,
      boardHydratedMs: null,
      firstInteractionMs: null,
      resourceCount: 0,
      decodedBytes: 0,
      largestResources: [],
      longTaskCount: 0,
      longTaskDurationMs: 0,
      trpcRequestCount: 0,
      trpcDuplicateRequestCount: 0,
      trpcDurationMs: 0,
      trpcIdleMs: null,
      error: describeError(error),
    };
  } finally {
    await browser?.close().catch(() => undefined);
  }
};

const runSyntheticIteration = async (
  iteration: number,
  clean: boolean,
  cache: "cold" | "restart",
  results: ScenarioMeasurement[],
) => {
  const next = await startNextDev({ clean, profileLabel: `${cache}-${iteration}` });
  const serverLogPath = join(outputDir, `next-${cache}-${iteration}.log`);
  try {
    const coldRoute = await fetchRoute(url, next.getOutput);
    const warmRoute = await fetchRoute(url, next.getOutput);
    const measurement = {
      iteration,
      cache,
      startup: next.startup,
      coldRoute,
      warmRoute,
      diagnostics: await copyDiagnostics(`${cache}-${iteration}`),
      memory: (await next.memorySampler?.snapshot()) ?? null,
      serverLogPath,
    } satisfies ScenarioMeasurement;
    results.push(measurement);
    routeValidation(coldRoute, `${cache} route ${iteration}`, true);
    routeValidation(warmRoute, `${cache} warm route ${iteration}`, false);
    return measurement;
  } finally {
    await writeFile(serverLogPath, next.getOutput());
    await next.memorySampler?.stop();
    await stopNextDev(next.server);
  }
};

const runBrowserIteration = async (iteration: number, warm: boolean) => {
  const cache = warm ? "warm-browser" : "cold-browser";
  const next = await startNextDev({ clean: !warm, profileLabel: `${cache}-${iteration}` });
  const serverLogPath = join(outputDir, `next-${cache}-${iteration}.log`);
  try {
    if (warm) {
      const warmRoute = await fetchRoute(browserTarget, next.getOutput);
      routeValidation(warmRoute, `browser warm preflight ${iteration}`, false);
    }
    const browser = await measureBrowser(browserTarget, { measureBoard: boardBenchmarkConfigured });
    const browserErrors = validateBrowserMeasurement(browser, {
      label: `${cache} browser ${iteration}`,
      measureBoard: boardBenchmarkConfigured,
    });
    if (browserErrors.length > 0) throw new Error(browserErrors.join("; "));
    return {
      iteration,
      cache: warm ? "warm" : "cold",
      startup: next.startup,
      browser,
      diagnostics: await copyDiagnostics(`${cache}-${iteration}`),
      memory: (await next.memorySampler?.snapshot()) ?? null,
      serverLogPath,
    } satisfies ScenarioMeasurement;
  } finally {
    await writeFile(serverLogPath, next.getOutput());
    await next.memorySampler?.stop();
    await stopNextDev(next.server);
  }
};

const summarizeScenario = (scenario: ScenarioMeasurement[]) => ({
  ready: summarize(scenario.map((measurement) => measurement.startup.wallReadyMs)),
  coldRoute: summarize(scenario.map((measurement) => measurement.coldRoute?.durationMs)),
  warmRoute: summarize(scenario.map((measurement) => measurement.warmRoute?.durationMs)),
  serverRequest: summarize(scenario.map((measurement) => measurement.coldRoute?.serverRequestMs)),
  framework: summarize(scenario.map((measurement) => measurement.coldRoute?.frameworkMs)),
  routeCompile: summarize(scenario.map((measurement) => measurement.coldRoute?.routeCompileMs)),
  proxyCompile: summarize(scenario.map((measurement) => measurement.coldRoute?.proxyCompileMs)),
  application: summarize(scenario.map((measurement) => measurement.coldRoute?.applicationMs)),
  browserResponseStatus: summarize(scenario.map((measurement) => measurement.browser?.responseStatus)),
  browserDom: summarize(scenario.map((measurement) => measurement.browser?.domContentLoadedMs)),
  boardHydrated: summarize(scenario.map((measurement) => measurement.browser?.boardHydratedMs)),
  firstInteraction: summarize(scenario.map((measurement) => measurement.browser?.firstInteractionMs)),
  decodedBytes: summarize(scenario.map((measurement) => measurement.browser?.decodedBytes)),
  longTaskDuration: summarize(scenario.map((measurement) => measurement.browser?.longTaskDurationMs)),
  trpcRequests: summarize(scenario.map((measurement) => measurement.browser?.trpcRequestCount)),
  trpcDuplicates: summarize(scenario.map((measurement) => measurement.browser?.trpcDuplicateRequestCount)),
  trpcDuration: summarize(scenario.map((measurement) => measurement.browser?.trpcDurationMs)),
  peakRssMb: summarize(scenario.map((measurement) => measurement.memory?.peakRssKb / 1024)),
  peakProcessCount: summarize(scenario.map((measurement) => measurement.memory?.peakProcessCount)),
});

const synthetic: ScenarioMeasurement[] = [];
const restart: ScenarioMeasurement[] = [];
const browsers: ScenarioMeasurement[] = [];
const hmr: HmrMeasurement[] = [];
let failure: unknown = null;

try {
  if (!startServer)
    throw new Error("--no-start is only useful for embedding this runner; provide a compatible running server.");

  for (let iteration = 1; iteration <= iterations; iteration += 1) {
    await runSyntheticIteration(iteration, true, "cold", synthetic);
    await runSyntheticIteration(iteration, false, "restart", restart);
    if (runBrowser) {
      browsers.push(await runBrowserIteration(iteration, false));
      browsers.push(await runBrowserIteration(iteration, true));
    }
    if (runHmr) hmr.push(await runHmrIteration(iteration));
  }
  const hmrErrors = hmr.flatMap((measurement) => validateHmrMeasurement(measurement, `HMR ${measurement.iteration}`));
  if (hmrErrors.length > 0) throw new Error(hmrErrors.join("; "));
} catch (error) {
  failure = error;
  process.exitCode = 1;
}

const scenarios = {
  coldSyntheticRoute: synthetic,
  restartWithFilesystemCache: restart,
  browserColdAndWarm: browsers,
  hmr,
};

const result = {
  schemaVersion: 3,
  status: failure === null ? "passed" : "failed",
  error: failure === null ? null : describeError(failure),
  startedAt,
  finishedAt: new Date().toISOString(),
  url,
  boardUrl: runBrowser && boardBenchmarkConfigured ? browserTarget : null,
  node: process.version,
  nextVersion: workspaceNextVersion,
  requestedNextVersion: nextVersion,
  nextBinOverride: nextBinOverride ?? null,
  typescriptMode,
  platform: process.platform,
  runner: process.env.GITHUB_ACTIONS === "true" ? (process.env.RUNNER_NAME ?? "github") : "local",
  config: {
    iterations,
    runBrowser,
    runHmr,
    cpuProfile,
    turbopackTracing,
    expectedStatus,
    readySettleMs,
    readinessUrl,
    browserColdUsesFreshServer: true,
    distDir: benchmarkDistDir,
    embeddedServices: false,
    memorySampleIntervalMs: Number(process.env.DEV_BENCHMARK_MEMORY_SAMPLE_INTERVAL_MS ?? 100),
    turbopackMemoryEviction: process.env.DEV_BENCHMARK_TURBOPACK_MEMORY_EVICTION ?? "auto",
    turbopackPluginRuntimeStrategy: process.env.DEV_BENCHMARK_TURBOPACK_PLUGIN_RUNTIME_STRATEGY ?? "workerThreads",
    useTypeScriptCli,
    storageStateUploaded: false,
  },
  scenarios,
  summary: {
    coldSyntheticRoute: summarizeScenario(synthetic),
    restartWithFilesystemCache: summarizeScenario(restart),
    browserColdAndWarm: summarizeScenario(browsers),
    hmr: summarize(hmr.map((measurement) => measurement.editToReadyMs)),
  },
  artifacts: {
    outputDir,
    traceHint: join(devOutputDir, "trace-turbopack"),
    serverLogs: [
      ...synthetic.map((measurement) => measurement.serverLogPath),
      ...restart.map((measurement) => measurement.serverLogPath),
      ...browsers.map((measurement) => measurement.serverLogPath),
    ],
  },
};

await writeFile(join(outputDir, "dev-benchmark.json"), `${JSON.stringify(result, null, 2)}\n`);

const table = {
  "cold route median (ms)": result.summary.coldSyntheticRoute.coldRoute.medianMs,
  "server request median (ms)": result.summary.coldSyntheticRoute.serverRequest.medianMs,
  "framework median (ms)": result.summary.coldSyntheticRoute.framework.medianMs,
  "route compile median (ms)": result.summary.coldSyntheticRoute.routeCompile.medianMs,
  "proxy compile median (ms)": result.summary.coldSyntheticRoute.proxyCompile.medianMs,
  "browser cold DOM median (ms)": summarize(
    browsers.filter((measurement) => measurement.cache === "cold").map((m) => m.browser?.domContentLoadedMs),
  ).medianMs,
  "browser warm DOM median (ms)": summarize(
    browsers.filter((measurement) => measurement.cache === "warm").map((m) => m.browser?.domContentLoadedMs),
  ).medianMs,
  "first interaction median (ms)": summarize(browsers.map((m) => m.browser?.firstInteractionMs)).medianMs,
  "decoded bytes median (MB)": (() => {
    const median = summarize(browsers.map((m) => m.browser?.decodedBytes)).medianMs;
    return median === null ? null : (median / 1_000_000).toFixed(2);
  })(),
  "duplicate tRPC requests median": summarize(browsers.map((m) => m.browser?.trpcDuplicateRequestCount)).medianMs,
  "cold peak RSS median (MB)": result.summary.coldSyntheticRoute.peakRssMb.medianMs,
  "restart peak RSS median (MB)": result.summary.restartWithFilesystemCache.peakRssMb.medianMs,
};
console.log("\nDev benchmark summary (median; JSON contains p95/stddev/outliers)");
console.table(table);
