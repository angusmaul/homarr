import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { chromium } from "@playwright/test";
import type { Browser, BrowserContext, Page } from "@playwright/test";

import { parseRuntimeMemorySnapshot, summarizeRuntimeMemory } from "./runtime-memory-lib.mts";
import type { RuntimeMemoryCheckpoint } from "./runtime-memory-lib.mts";

const require = createRequire(import.meta.url);
const { createSqliteDbFileAsync } = require("../../e2e/shared/e2e-db.ts") as typeof import("../../e2e/shared/e2e-db");

const execFileAsync = promisify(execFile);
const outputDir = resolve(process.env.RUNTIME_BENCHMARK_OUTPUT_DIR ?? "runtime-memory-results");
const settleMs = Number(process.env.RUNTIME_BENCHMARK_SETTLE_MS ?? 10 * 60 * 1000);
const image = process.env.RUNTIME_BENCHMARK_IMAGE ?? "homarr-e2e";
const maxSettledBytes = Number(process.env.RUNTIME_BENCHMARK_MAX_SETTLED_MB ?? 300) * 1024 * 1024;
const maxStartupBytes = Number(process.env.RUNTIME_BENCHMARK_MAX_STARTUP_MB ?? 200) * 1024 * 1024;
const maxGrowthPercent = Number(process.env.RUNTIME_BENCHMARK_MAX_GROWTH_PERCENT ?? 20);
const pollingWorkloadMs = Number(process.env.RUNTIME_BENCHMARK_POLLING_MS ?? 35_000);
const embeddedServices = process.env.RUNTIME_BENCHMARK_EMBEDDED_SERVICES !== "false";
const benchmarkUsername = "demo";
const benchmarkPassword = "RuntimeMemoryP4ss!";
const routePaths = (
  process.env.RUNTIME_BENCHMARK_ROUTES ??
  "/,/manage/settings,/manage/boards,/manage/apps,/manage/integrations,/manage/custom-widgets,/manage/medias,/manage/search-engines,/manage/tools/backup,/manage/tools/certificates,/manage/tools/docker,/manage/tools/logs,/manage/tools/tasks,/manage/users,/manage/users/groups"
)
  .split(",")
  .filter(Boolean);

if (!Number.isFinite(settleMs) || settleMs < 0) throw new Error("RUNTIME_BENCHMARK_SETTLE_MS must be non-negative");
if (!Number.isFinite(pollingWorkloadMs) || pollingWorkloadMs < 0) {
  throw new Error("RUNTIME_BENCHMARK_POLLING_MS must be non-negative");
}

const memoryScript = String.raw`
node_pid=""
node_pid="$(ps -o pid,comm | awk 'NR > 1 && $2 ~ /^next-server/ { print $1; exit }')"
echo "memory_current=$(cat /sys/fs/cgroup/memory.current)"
memory_peak="$(cat /sys/fs/cgroup/memory.peak 2>/dev/null || true)"
case "$memory_peak" in ''|'max') ;; *) echo "memory_peak=$memory_peak" ;; esac
awk '/^anon / { print "cgroup_anon=" $2 } /^file / { print "cgroup_file=" $2 }' /sys/fs/cgroup/memory.stat
for status_file in /proc/[0-9]*/status; do
  process_dir="\${status_file%/status}"
  process_values="$(awk '/^Name:/ { name=$2 } /^Pid:/ { pid=$2 } /^PPid:/ { ppid=$2 } /^VmRSS:/ { rss=$2 } END { print pid "|" ppid "|" rss "|" name }' "$status_file")"
  process_pss="$(awk '/^Pss:/ { print $2 }' "$process_dir/smaps_rollup" 2>/dev/null || echo 0)"
  echo "process=$process_values|$process_pss"
done
if [ -n "$node_pid" ]; then
  echo "node_pid=$node_pid"
  awk '
    /^Rss:/ { print "node_rss_kb=" $2 }
    /^Pss:/ { print "node_pss_kb=" $2 }
    /^Anonymous:/ { print "node_anon_kb=" $2 }
    /^Private_Dirty:/ { print "node_private_dirty_kb=" $2 }
  ' "/proc/$node_pid/smaps_rollup"
fi
redis_info="$(redis-cli INFO memory 2>/dev/null | tr -d '\r' || true)"
redis_used="$(printf '%s\n' "$redis_info" | awk -F: '/^used_memory:/ { print $2 }')"
redis_peak="$(printf '%s\n' "$redis_info" | awk -F: '/^used_memory_peak:/ { print $2 }')"
query_keys="$(redis-cli --scan --pattern 'qc:*' 2>/dev/null || true)"
query_key_count="$(printf '%s\n' "$query_keys" | awk 'NF { count++ } END { print count + 0 }')"
query_bytes=0
for key in $query_keys; do
  bytes="$(redis-cli STRLEN "$key" 2>/dev/null || echo 0)"
  query_bytes=$((query_bytes + bytes))
done
[ -n "$redis_used" ] || redis_used=0
[ -n "$redis_peak" ] || redis_peak=0
echo "redis_used_memory=$redis_used"
echo "redis_used_memory_peak=$redis_peak"
echo "redis_query_cache_keys=$query_key_count"
echo "redis_query_cache_bytes=$query_bytes"
`;

const captureCheckpointAsync = async (
  containerId: string,
  baseUrl: string,
  benchmarkToken: string,
  name: string,
): Promise<RuntimeMemoryCheckpoint> => {
  const nodeMemoryResponse = await fetch(`${baseUrl}/api/health/runtime-memory`, {
    headers: { "x-homarr-runtime-memory-token": benchmarkToken },
  });
  if (!nodeMemoryResponse.ok) {
    throw new Error(`Unable to collect Node memory for ${name}: HTTP ${nodeMemoryResponse.status}`);
  }
  const nodeMemory = (await nodeMemoryResponse.json()) as NodeJS.MemoryUsage;
  const { stdout } = await execFileAsync("docker", ["exec", containerId, "sh", "-c", memoryScript], {
    maxBuffer: 4 * 1024 * 1024,
  });
  const snapshot = `${stdout}node_heap_total=${nodeMemory.heapTotal}
node_heap_used=${nodeMemory.heapUsed}
node_external=${nodeMemory.external}
node_array_buffers=${nodeMemory.arrayBuffers}
`;
  await writeFile(resolve(outputDir, `${name}.txt`), snapshot);
  return parseRuntimeMemorySnapshot(name, snapshot);
};

const waitForReadyAsync = async (baseUrl: string) => {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}/api/health/ready`);
      if (response.ok) return;
    } catch {
      // The server socket is not listening yet.
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 1_000));
  }
  throw new Error(`Runtime benchmark container did not become ready at ${baseUrl}`);
};

await mkdir(outputDir, { recursive: true });
process.env.CI = "true";
const containerName = `homarr-runtime-memory-${process.pid}`;
const benchmarkToken = randomUUID();
const runnerStartedAtMs = Number(process.env.RUNTIME_BENCHMARK_RUNNER_START_MS);
let localMountPath: string | undefined;
let browser: Browser | undefined;
let context: BrowserContext | undefined;
let page: Page | undefined;

try {
  const database = await createSqliteDbFileAsync();
  localMountPath = database.localMountPath;
  process.env.DB_DRIVER = "better-sqlite3";
  process.env.DB_URL = resolve(localMountPath, "db", "db.sqlite");
  process.env.SKIP_ENV_VALIDATION = "true";
  const [{ seedDataAsync }, { hashPasswordAsync }, { eq }, { users }] = await Promise.all([
    import("../../packages/db/migrations/seed"),
    import("../../packages/auth/security"),
    import("../../packages/db"),
    import("../../packages/db/schema"),
  ]);
  const previousDemoMode = process.env.DEMO_MODE;
  process.env.DEMO_MODE = "true";
  try {
    await seedDataAsync(database.db as never);
  } finally {
    if (previousDemoMode === undefined) delete process.env.DEMO_MODE;
    else process.env.DEMO_MODE = previousDemoMode;
  }
  await database.db
    .update(users)
    .set({ password: await hashPasswordAsync(benchmarkPassword) })
    .where(eq(users.name, benchmarkUsername));

  const { stdout: containerIdOutput } = await execFileAsync("docker", [
    "run",
    "--detach",
    "--rm",
    "--name",
    containerName,
    "--publish",
    "127.0.0.1::7575",
    "--volume",
    `${localMountPath}:/appdata`,
    "--env",
    "NO_EXTERNAL_CONNECTION=true",
    "--env",
    "UNSAFE_ENABLE_MOCK_INTEGRATION=true",
    "--env",
    `SECRET_ENCRYPTION_KEY=${"0".repeat(64)}`,
    "--env",
    "LOG_LEVEL=warn",
    "--env",
    `HOMARR_EMBEDDED_SERVICES=${String(embeddedServices)}`,
    "--env",
    `HOMARR_RUNTIME_MEMORY_BENCHMARK_TOKEN=${benchmarkToken}`,
    image,
  ]);
  const containerId = containerIdOutput.trim();
  const { stdout: portOutput } = await execFileAsync("docker", ["port", containerId, "7575/tcp"]);
  const port = Number(portOutput.trim().match(/:(\d+)$/)?.[1]);
  if (!Number.isInteger(port)) throw new Error(`Unable to resolve mapped Homarr port from ${portOutput}`);
  const baseUrl = `http://127.0.0.1:${port}`;
  await waitForReadyAsync(baseUrl);

  browser = await chromium.launch();
  context = await browser.newContext();
  page = await context.newPage();
  const checkpoints: RuntimeMemoryCheckpoint[] = [];
  const routeTimings: Array<{ path: string; durationMs: number; status: number | null }> = [];
  let widgetRequestCount = 0;
  let webSocketCount = 0;
  page.on("request", (request) => {
    if (request.url().includes("/api/trpc/widget.")) widgetRequestCount += 1;
  });
  page.on("websocket", () => {
    webSocketCount += 1;
  });

  checkpoints.push(await captureCheckpointAsync(containerId, baseUrl, benchmarkToken, "startup"));

  await page.goto(`${baseUrl}/auth/login?callbackUrl=${encodeURIComponent("/boards/default")}`);
  await page.getByLabel("Username").fill(benchmarkUsername);
  await page.locator("#password").fill(benchmarkPassword);
  await page.locator("css=button[type='submit']").click();
  await page.waitForURL("**/boards/default", { timeout: 15_000 });
  const boardResponse = await page.reload();
  if (!boardResponse?.ok()) {
    throw new Error(`Representative board failed to load: HTTP ${String(boardResponse?.status() ?? "none")}`);
  }
  await page.waitForLoadState("networkidle");
  if (pollingWorkloadMs > 0) await page.waitForTimeout(pollingWorkloadMs);
  if (widgetRequestCount === 0) throw new Error("Representative board produced no widget polling requests");
  if (embeddedServices && webSocketCount === 0) {
    throw new Error("Representative board opened no WebSocket connection");
  }
  checkpoints.push(await captureCheckpointAsync(containerId, baseUrl, benchmarkToken, "first-board"));

  for (const path of routePaths) {
    const startedAt = performance.now();
    const response = await page.goto(`${baseUrl}${path}`, { waitUntil: "domcontentloaded" });
    if (!response?.ok()) {
      throw new Error(`Runtime route ${path} failed: HTTP ${String(response?.status() ?? "none")}`);
    }
    await page.waitForTimeout(250);
    routeTimings.push({
      path,
      durationMs: Math.round(performance.now() - startedAt),
      status: response?.status() ?? null,
    });
  }
  checkpoints.push(await captureCheckpointAsync(containerId, baseUrl, benchmarkToken, "route-sweep"));

  if (settleMs > 0) await new Promise((resolveDelay) => setTimeout(resolveDelay, settleMs));
  checkpoints.push(await captureCheckpointAsync(containerId, baseUrl, benchmarkToken, "settled"));

  const summary = summarizeRuntimeMemory(checkpoints);
  const result = {
    schemaVersion: 1,
    image,
    variant: {
      nextMode: process.env.RUNTIME_BENCHMARK_NEXT_MODE ?? "default",
      nextCacheMaxMemorySizeMb: Number(process.env.RUNTIME_BENCHMARK_NEXT_CACHE_MB ?? 10),
      embeddedServices,
    },
    platform: {
      host: process.arch,
      image: (
        await execFileAsync("docker", ["image", "inspect", image, "--format", "{{.Architecture}}"])
      ).stdout.trim(),
      nextVersion: (
        await execFileAsync("docker", [
          "exec",
          containerId,
          "node",
          "-p",
          "require('/app/node_modules/next/package.json').version",
        ])
      ).stdout.trim(),
    },
    workload: {
      routes: routeTimings,
      settleMs,
      pollingWorkloadMs,
      widgetRequestCount,
      webSocketCount,
    },
    checkpoints,
    summary,
    runnerElapsedMs: Number.isFinite(runnerStartedAtMs) ? Date.now() - runnerStartedAtMs : null,
    acceptance: {
      maxSettledBytes,
      maxStartupBytes,
      maxGrowthPercent,
      startupWithinLimit: summary.startupBytes !== null && summary.startupBytes <= maxStartupBytes,
      settledWithinLimit: summary.settledBytes !== null && summary.settledBytes <= maxSettledBytes,
      growthWithinLimit: summary.growthPercent !== null && summary.growthPercent <= maxGrowthPercent,
    },
  };
  await writeFile(resolve(outputDir, "runtime-memory.json"), `${JSON.stringify(result, null, 2)}\n`);

  const rows = checkpoints.map(
    (checkpoint) =>
      `| ${checkpoint.name} | ${(checkpoint.container.currentBytes / 1024 / 1024).toFixed(1)} | ${
        checkpoint.node ? (checkpoint.node.pssBytes / 1024 / 1024).toFixed(1) : "n/a"
      } | ${
        checkpoint.node?.heap ? (checkpoint.node.heap.usedBytes / 1024 / 1024).toFixed(1) : "n/a"
      } | ${checkpoint.redis ? (checkpoint.redis.usedMemoryBytes / 1024 / 1024).toFixed(1) : "n/a"} |`,
  );
  const markdown = [
    "## Runtime memory benchmark",
    "",
    "| Checkpoint | Container MiB | Node PSS MiB | Node heap MiB | Redis MiB |",
    "| --- | ---: | ---: | ---: | ---: |",
    ...rows,
    "",
    `Startup limit: ${result.acceptance.startupWithinLimit ? "pass" : "fail"}; settled limit: ${
      result.acceptance.settledWithinLimit ? "pass" : "fail"
    }; growth limit: ${result.acceptance.growthWithinLimit ? "pass" : "fail"}.`,
  ].join("\n");
  console.log(markdown);
  if (process.env.GITHUB_STEP_SUMMARY) {
    await writeFile(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`, { flag: "a" });
  }
  if (
    !result.acceptance.startupWithinLimit ||
    !result.acceptance.settledWithinLimit ||
    !result.acceptance.growthWithinLimit
  ) {
    process.exitCode = 1;
  }
} finally {
  await page?.close().catch(() => undefined);
  await context?.close().catch(() => undefined);
  await browser?.close().catch(() => undefined);
  await execFileAsync("docker", ["rm", "--force", containerName]).catch(() => undefined);
  if (localMountPath) await rm(localMountPath, { recursive: true, force: true }).catch(() => undefined);
}
