import { createWriteStream } from "node:fs";
import { copyFile, cp, lstat, mkdir, readFile, readdir, rm, stat, symlink, unlink, writeFile } from "node:fs/promises";
import { execFileSync, spawn } from "node:child_process";
import { performance } from "node:perf_hooks";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

import { createProcessTreeMemorySampler } from "./process-memory.mts";
import type { ProcessTreeMemory } from "./process-memory.mts";

const root = process.cwd();
const appDir = join(root, "apps", "nextjs");
const argv = new Set(process.argv.slice(2));
const mode =
  process.env.BENCHMARK_MODE ?? process.argv.find((value) => value.startsWith("--mode="))?.split("=")[1] ?? "all";
const typescriptMode = process.env.BENCHMARK_TYPESCRIPT_MODE ?? "ts7";
const nextVersion = process.env.BENCHMARK_NEXT_VERSION ?? "workspace";
const typescriptPreviewVersion = process.env.BENCHMARK_TYPESCRIPT_VERSION ?? "7.0.2";
const typescriptCompatibilityVersion = process.env.BENCHMARK_TYPESCRIPT_COMPATIBILITY_VERSION ?? "6.0.2";
const typescriptCheckers = process.env.BENCHMARK_TYPESCRIPT_CHECKERS;
const useTypeScriptCli = process.env.BENCHMARK_NEXT_USE_TYPESCRIPT_CLI !== "false";
const outputDir = resolve(process.env.BENCHMARK_OUTPUT_DIR ?? join(root, "benchmark-results"));
const rootPackage = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as {
  packageManager?: string;
  version: string;
};
const nextDistDir = process.env.BENCHMARK_NEXT_DIST_DIR ?? ".next";
const nextOutputDir = resolve(appDir, nextDistDir);
const nextOutputRelative = relative(appDir, nextOutputDir);
if (!nextOutputRelative || nextOutputRelative.startsWith("..") || isAbsolute(nextOutputRelative)) {
  throw new Error(`BENCHMARK_NEXT_DIST_DIR must stay inside ${appDir}`);
}
const readWorkspaceNextVersion = async () => {
  try {
    return (
      JSON.parse(await readFile(join(root, "node_modules", "next", "package.json"), "utf8")) as {
        version?: string;
      }
    ).version;
  } catch {
    return undefined;
  }
};
let workspaceNextVersion = await readWorkspaceNextVersion();
let useWorkspaceNext = nextVersion === "workspace" || nextVersion === workspaceNextVersion;
const phases: Array<Record<string, unknown>> = [];
const typecheckDiagnostics: {
  cold: Array<Record<string, unknown>>;
  warm: Array<Record<string, unknown>>;
} = { cold: [], warm: [] };
const dockerCold =
  mode === "cold" ||
  (mode === "all" && process.env.BENCHMARK_DOCKER_COLD !== "false") ||
  process.env.BENCHMARK_DOCKER_COLD === "true";
const dockerCacheScope = process.env.BENCHMARK_DOCKER_CACHE_SCOPE ?? "homarr-benchmark-linux-amd64";

// Match the production Docker and hosted CI build environment. A local
// developer's existing .env is deliberately left untouched, but build-time
// validation must not make benchmark results depend on private runtime values.
process.env.CI ??= "true";
process.env.SKIP_ENV_VALIDATION ??= "true";

await mkdir(outputDir, { recursive: true });

const commandVersion = (command: string, args: string[]) => {
  try {
    return execFileSync(command, args, {
      cwd: root,
      encoding: "utf8",
      timeout: 10_000,
      killSignal: "SIGTERM",
    }).trim();
  } catch {
    return "unavailable";
  }
};

const cacheStatus = (output: string) => {
  const hits = (output.match(/cache hit|cached|replaying logs/gi) ?? []).length;
  const misses = (output.match(/cache miss/gi) ?? []).length;
  const bypasses = (output.match(/cache bypass/gi) ?? []).length;
  if (hits === 0 && misses === 0 && bypasses === 0) return "unknown";
  return `${hits} hit, ${misses} miss, ${bypasses} bypass`;
};

const controlledChangeTarget = () => {
  if (process.env.BENCHMARK_SYNTHETIC_CHANGES === "false") return null;
  if (mode === "app-change") return join(root, "apps", "nextjs", "src", "constants.ts");
  if (mode === "dependency-change") return join(root, "packages", "common", "src", "index.ts");
  return null;
};

const readJson = async (path: string) => {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return null;
  }
};

const summarizeTurboRuns = async () => {
  const files = await findFiles(join(root, ".turbo", "runs"), (name) => name.endsWith(".json"));
  const summary = { files, tasks: 0, hits: 0, misses: 0, bypasses: 0, unknown: 0 };
  for (const file of files) {
    const run = await readJson(join(root, file));
    if (!Array.isArray(run?.tasks)) continue;
    for (const task of run.tasks) {
      summary.tasks += 1;
      const status = String(task.cache?.status ?? "").toUpperCase();
      if (status === "HIT") summary.hits += 1;
      else if (status === "MISS") summary.misses += 1;
      else if (status.includes("BYPASS")) summary.bypasses += 1;
      else summary.unknown += 1;
    }
  }
  return summary;
};

const addExternalPhase = (name: string, durationEnv: string, cache = "unknown") => {
  const durationMs = Number(process.env[durationEnv]);
  if (!Number.isFinite(durationMs)) return;
  phases.push({
    name,
    command: "workflow action",
    startedAt: null,
    durationMs,
    exitCode: 0,
    cacheStatus: cache,
    log: null,
  });
};

const metadataDigest = (metadata: unknown) => {
  if (!metadata || typeof metadata !== "object") return null;
  const digest = (metadata as Record<string, unknown>)["containerimage.digest"];
  return typeof digest === "string" ? digest : null;
};

const parseTypeScriptDiagnostics = (output: string) => {
  const readNumber = (label: string) => {
    const match = output.match(new RegExp(`^${label}:\\s*([\\d.]+)`, "m"));
    return match ? Number(match[1]) : null;
  };
  const readDuration = (label: string) => {
    const match = output.match(new RegExp(`^${label}:\\s*([\\d.]+)s`, "m"));
    return match ? Math.round(Number(match[1]) * 1_000) : null;
  };

  return {
    files: readNumber("Files"),
    lines: readNumber("Lines"),
    types: readNumber("Types"),
    instantiations: readNumber("Instantiations"),
    memoryUsedKb: readNumber("Memory used"),
    parseMs: readDuration("Parse time"),
    bindMs: readDuration("Bind time"),
    checkMs: readDuration("Check time"),
    emitMs: readDuration("Emit time"),
    totalMs: readDuration("Total time"),
  };
};

const writeResults = async (error?: unknown) => {
  const dockerBuildMetadata = await readJson(join(outputDir, "docker-metadata.json"));
  const dockerRepeatMetadata = await readJson(join(outputDir, "docker-metadata-repeat.json"));
  const result = {
    schemaVersion: 2,
    status: error ? "failed" : "passed",
    error: error instanceof Error ? error.message : error ? String(error) : undefined,
    mode,
    commit: commandVersion("git", ["rev-parse", "HEAD"]),
    ref: process.env.GITHUB_REF_NAME ?? commandVersion("git", ["branch", "--show-current"]),
    runner: {
      os: process.env.RUNNER_OS ?? process.platform,
      arch: process.env.RUNNER_ARCH ?? process.arch,
      platform: process.env.TURBO_PLATFORM ?? process.platform,
      name: process.env.RUNNER_NAME ?? "local",
      runId: process.env.GITHUB_RUN_ID ?? null,
    },
    next: {
      mode: process.env.BENCHMARK_NEXT_MODE ?? "default",
      version: workspaceNextVersion,
      requestedVersion: nextVersion,
      useTypeScriptCli,
      filesystemCache: process.env.NEXT_BUILD_FS_CACHE === "true",
      distDir: nextDistDir,
      buildCpus: process.env.BENCHMARK_NEXT_BUILD_CPUS ?? null,
      prerenderSourceMaps: process.env.BENCHMARK_NEXT_PRERENDER_SOURCE_MAPS ?? null,
    },
    docker: {
      cache: process.env.BENCHMARK_DOCKER_CACHE ?? "local",
      cacheScope: dockerCacheScope,
      cold: dockerCold,
    },
    versions: {
      node: process.version,
      pnpm: rootPackage.packageManager?.replace(/^pnpm@/, "") ?? "unavailable",
      turbo: commandVersion(join(root, "node_modules", ".bin", "turbo"), ["--version"]),
      next: useWorkspaceNext
        ? commandVersion(join(root, "node_modules", ".bin", "next"), ["--version"])
        : `Next.js ${nextVersion}`,
      typescript: commandVersion(join(root, "node_modules", ".bin", "tsc"), ["--version"]),
      docker: commandVersion("docker", ["version", "--format", "{{.Server.Version}}"]),
    },
    cache: {
      pnpmStore: process.env.BENCHMARK_PNPM_CACHE_HIT ?? "unknown",
      turboRemoteConfigured: Boolean(process.env.TURBO_API && process.env.TURBO_TEAM && process.env.TURBO_TOKEN),
      turboSignatureConfigured: Boolean(process.env.TURBO_REMOTE_CACHE_SIGNATURE_KEY),
      docker: process.env.BENCHMARK_DOCKER_CACHE ?? "local",
    },
    phases,
    typecheckDiagnostics,
    artifacts: {
      outputDir: relative(root, outputDir),
      turboRuns: await findFiles(join(root, ".turbo", "runs"), (name) => name.endsWith(".json")),
      turboDry: relative(root, join(outputDir, "turbo-dry.json")),
      turboProfile: relative(root, join(outputDir, "turbo-profile.json")),
      turboCache: await summarizeTurboRuns(),
      nextProfiles: [
        ...(await findFiles(join(outputDir, "next-profiles"), () => true)),
        ...(await findFiles(join(outputDir, "next-profiles-app"), () => true)),
      ],
      docker: {
        build: { metadata: dockerBuildMetadata, digest: metadataDigest(dockerBuildMetadata) },
        repeat: { metadata: dockerRepeatMetadata, digest: metadataDigest(dockerRepeatMetadata) },
      },
    },
  };
  await writeFile(join(outputDir, "benchmark.json"), `${JSON.stringify(result, null, 2)}\n`);
};

async function findFiles(directory: string, predicate: (name: string) => boolean): Promise<string[]> {
  try {
    const entries = await readdir(directory, { withFileTypes: true });
    const files: string[] = [];
    for (const entry of entries) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) files.push(...(await findFiles(path, predicate)));
      else if (predicate(entry.name)) files.push(relative(root, path));
    }
    return files;
  } catch {
    return [];
  }
}

async function runPhase(
  name: string,
  command: string,
  args: string[],
  options: { env?: NodeJS.ProcessEnv; captureOutput?: boolean; cwd?: string } = {},
) {
  const logPath = join(outputDir, `${name}.log`);
  const log = createWriteStream(logPath);
  const startedAt = new Date().toISOString();
  const started = performance.now();
  const timeoutMs = Number(process.env.BENCHMARK_PHASE_TIMEOUT_MS ?? 1_800_000);
  let stdout = "";
  let stderr = "";
  let memory: ProcessTreeMemory | null = null;
  let memorySampler: ReturnType<typeof createProcessTreeMemorySampler> | null = null;

  const exitCode = await new Promise<number>((resolveExit, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd ?? root,
      env: { ...process.env, ...options.env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    if (child.pid !== undefined) {
      memorySampler = createProcessTreeMemorySampler(
        child.pid,
        Number(process.env.BENCHMARK_MEMORY_SAMPLE_INTERVAL_MS ?? 100),
      );
    }
    let timedOut = false;
    const timeout =
      timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            child.kill("SIGTERM");
            const forceKill = setTimeout(() => child.kill("SIGKILL"), 5_000);
            forceKill.unref();
          }, timeoutMs)
        : undefined;
    timeout?.unref();
    child.stdout.on("data", (chunk: Buffer) => {
      const value = chunk.toString();
      stdout += value;
      log.write(value);
      if (!options.captureOutput) process.stdout.write(value);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      const value = chunk.toString();
      stderr += value;
      log.write(value);
      process.stderr.write(value);
    });
    child.on("error", reject);
    // Resolve on process exit instead of waiting for every pipe close. Some
    // compiler/tooling subprocesses leave a pipe handle open after emitting
    // their complete diagnostics, which used to make this benchmark hang
    // indefinitely even though the phase had finished.
    child.on("exit", (code) => {
      if (timeout) clearTimeout(timeout);
      resolveExit(timedOut ? 124 : (code ?? 1));
    });
  }).finally(async () => {
    memory = (await memorySampler?.stop()) ?? null;
  });
  await new Promise<void>((resolveClose) => log.end(resolveClose));

  const durationMs = Math.round(performance.now() - started);
  phases.push({
    name,
    command: [command, ...args].join(" "),
    startedAt,
    durationMs,
    exitCode,
    memory,
    cacheStatus: cacheStatus(`${stdout}\n${stderr}`),
    log: relative(root, logPath),
  });

  if (options.captureOutput) await writeFile(join(outputDir, `${name}.out`), stdout);
  if (exitCode !== 0) throw new Error(`${name} failed with exit code ${exitCode}`);
  return stdout;
}

async function cleanBuildOutputs() {
  const targets = [
    ".turbo",
    "apps/nextjs/.next",
    "apps/nextjs/.next-profiles",
    ".next-profiles",
    "apps/docs/build",
    "apps/docs/.docusaurus",
    "packages/cli/cli.cjs",
    "packages/db/migrations/mysql/migrate.cjs",
    "packages/db/migrations/postgresql/migrate.cjs",
    "packages/db/migrations/sqlite/migrate.cjs",
  ];
  await Promise.all(targets.map((target) => rm(join(root, target), { force: true, recursive: true })));
}

async function copyProfiles() {
  const destinations = [
    [join(root, ".next", "cpu-profiles"), join(outputDir, "next-cpu-profiles-root")],
    [join(nextOutputDir, "cpu-profiles"), join(outputDir, "next-cpu-profiles")],
  ];
  for (const [source, destination] of destinations) {
    try {
      await stat(source);
      await mkdir(destination, { recursive: true });
      const files = await findFiles(source, () => true);
      await Promise.all(
        files.map(async (file) => {
          const sourcePath = join(root, file);
          const destinationPath = join(destination, relative(source, sourcePath));
          await mkdir(dirname(destinationPath), { recursive: true });
          await copyFile(sourcePath, destinationPath);
        }),
      );
    } catch {
      // The profile directory is only created when Next successfully emits a profile.
    }
  }
}

async function runTurbo() {
  const affected = mode === "app-change" || mode === "dependency-change";
  const affectedArgs = affected ? ["--affected"] : [];
  const changeTarget = controlledChangeTarget();
  const original = changeTarget ? await readFile(changeTarget, "utf8") : null;

  try {
    if (changeTarget && original !== null) {
      await writeFile(changeTarget, `${original}\n// Controlled ${mode} benchmark input.\n`);
    }

    const dryOutput = await runPhase(
      "turbo-dry",
      join(root, "node_modules", ".bin", "turbo"),
      ["run", "build", "build:migrations", ...affectedArgs, "--dry=json"],
      { captureOutput: true },
    );
    await writeFile(join(outputDir, "turbo-dry.json"), dryOutput);

    const profilePath = join(outputDir, "turbo-profile.json");
    await runPhase("turbo-build", join(root, "node_modules", ".bin", "turbo"), [
      "run",
      "build",
      "build:migrations",
      ...affectedArgs,
      "--summarize",
      `--profile=${profilePath}`,
      "--output-logs=errors-only",
    ]);
    await runPhase("turbo-repeat", join(root, "node_modules", ".bin", "turbo"), [
      "run",
      "build",
      "build:migrations",
      ...affectedArgs,
      "--summarize",
      "--output-logs=errors-only",
    ]);
  } finally {
    if (changeTarget && original !== null) await writeFile(changeTarget, original);
  }
}

async function runTypecheckDiagnostics() {
  const projects = (
    process.env.BENCHMARK_TYPECHECK_PROJECTS ?? "apps/nextjs,packages/widgets,packages/api,packages/translation"
  )
    .split(",")
    .map((project) => project.trim())
    .filter(Boolean);

  for (const cache of ["cold", "warm"] as const) {
    for (const project of projects) {
      const projectPath = resolve(root, project);
      const projectRelative = relative(root, projectPath);
      if (!projectRelative || projectRelative.startsWith("..") || isAbsolute(projectRelative))
        throw new Error(`Typecheck project must be inside the repository: ${project}`);
      if (cache === "cold") {
        await rm(join(projectPath, "node_modules", ".cache", "tsbuildinfo.json"), { force: true });
      }

      const compilerCommand = typescriptMode === "ts7" ? join(root, "node_modules", ".bin", "tsc") : "pnpm";
      const compilerArgs =
        typescriptMode === "ts7"
          ? []
          : ["dlx", "--package", `@typescript/typescript6@${typescriptCompatibilityVersion}`, "tsc"];
      const output = await runPhase(
        `typecheck-${cache}-${project.replaceAll("/", "-")}`,
        compilerCommand,
        [
          ...compilerArgs,
          "-p",
          join(projectPath, "tsconfig.json"),
          "--noEmit",
          "--extendedDiagnostics",
          "--pretty",
          "false",
          ...(typescriptCheckers ? ["--checkers", typescriptCheckers] : []),
        ],
        { captureOutput: true },
      );
      typecheckDiagnostics[cache].push({ project, ...parseTypeScriptDiagnostics(output) });
    }
  }
}

async function runNext({ clean = true, profile = true }: { clean?: boolean; profile?: boolean } = {}) {
  if (clean) await rm(nextOutputDir, { force: true, recursive: true });
  const nextMode = process.env.BENCHMARK_NEXT_MODE ?? "default";
  const modeFlag = nextMode === "webpack" || nextMode === "turbopack" ? `--${nextMode}` : null;
  const nextCommand = (args: string[], kind: "build" | "exec") =>
    useWorkspaceNext
      ? {
          command: join(root, "node_modules", ".bin", "dotenv"),
          args: [
            "-e",
            "../../.env",
            "--",
            process.execPath,
            join(root, "node_modules", "next", "dist", "bin", "next"),
            ...(kind === "build" ? ["build"] : []),
            ...args,
          ],
          cwd: appDir,
        }
      : {
          command: join(root, "node_modules", ".bin", "dotenv"),
          args: [
            "-e",
            "../../.env",
            "--",
            "pnpm",
            "dlx",
            "--package",
            `next@${nextVersion}`,
            ...(typescriptMode === "ts7" ? ["--package", `typescript@${typescriptPreviewVersion}`] : []),
            "--package",
            "sass@1.101.0",
            "next",
            ...(kind === "build" ? ["build"] : []),
            ...args,
          ],
          cwd: appDir,
        };
  const nextEnv = {
    HOMARR_VERSION: rootPackage.version,
    HOMARR_USE_TYPESCRIPT_CLI: useTypeScriptCli ? "true" : "false",
    HOMARR_NEXT_DIST_DIR: nextDistDir,
    HOMARR_NEXT_BUILD_CPUS: process.env.BENCHMARK_NEXT_BUILD_CPUS,
    HOMARR_NEXT_PRERENDER_SOURCE_MAPS: process.env.BENCHMARK_NEXT_PRERENDER_SOURCE_MAPS,
  };
  const build = nextCommand(modeFlag ? [modeFlag] : [], "build");
  await runPhase("next-build", build.command, build.args, {
    cwd: build.cwd,
    env: nextEnv,
  });
  const runRepeat =
    process.env.BENCHMARK_NEXT_REPEAT === "true" ||
    process.env.NEXT_BUILD_FS_CACHE === "true" ||
    mode === "app-change" ||
    mode === "dependency-change";
  if (runRepeat) {
    const changeTarget = controlledChangeTarget();
    const original = changeTarget ? await readFile(changeTarget, "utf8") : null;
    try {
      if (changeTarget && original !== null) {
        await writeFile(changeTarget, `${original}\n// Controlled ${mode} benchmark input.\n`);
      }
      const phase = changeTarget ? `next-${mode}` : "next-repeat";
      await runPhase(phase, build.command, build.args, { cwd: build.cwd, env: nextEnv });
    } finally {
      if (changeTarget && original !== null) await writeFile(changeTarget, original);
    }
  }

  if (profile && process.env.BENCHMARK_SKIP_ANALYZE !== "true") {
    const analyze = nextCommand(["experimental-analyze", "--output"], "exec");
    await runPhase("next-analyze", analyze.command, analyze.args, { cwd: analyze.cwd });
    const analyzeSource = join(nextOutputDir, "diagnostics", "analyze");
    const analyzeDestination = join(outputDir, "next-analysis");
    if (await stat(analyzeSource).catch(() => null)) {
      await cp(analyzeSource, analyzeDestination, { recursive: true });
    }
  }

  if (profile) {
    await rm(nextOutputDir, { force: true, recursive: true });
    const profiled = nextCommand(
      [...(modeFlag ? [modeFlag] : []), "--debug", "--profile", "--experimental-cpu-prof"],
      "build",
    );
    await runPhase("next-profile", profiled.command, profiled.args, {
      cwd: profiled.cwd,
      env: nextEnv,
    });
    await copyProfiles();
  }
}

let nextTypescriptLink: string | null = null;

async function prepareNextTypeScript7() {
  if (useWorkspaceNext || typescriptMode !== "ts7") return;

  const linkPath = join(root, "apps", "nextjs", "node_modules", "typescript");
  if (await lstat(linkPath).catch(() => null)) {
    throw new Error(`Cannot prepare the TS7 benchmark because ${linkPath} already exists.`);
  }

  const started = performance.now();
  const packagePath = execFileSync(
    "pnpm",
    [
      "dlx",
      "--package",
      `typescript@${typescriptPreviewVersion}`,
      "sh",
      "-c",
      'cd "$(dirname "$(command -v tsc)")/../typescript" && pwd',
    ],
    { cwd: root, encoding: "utf8", timeout: 120_000 },
  ).trim();
  await symlink(packagePath, linkPath, "dir");
  nextTypescriptLink = linkPath;
  phases.push({
    name: "next-typescript-setup",
    command: `pnpm dlx typescript@${typescriptPreviewVersion}`,
    startedAt: new Date().toISOString(),
    durationMs: Math.round(performance.now() - started),
    exitCode: 0,
    cacheStatus: "pnpm dlx cache",
    log: null,
  });
}

async function cleanupNextTypeScript7() {
  if (nextTypescriptLink === null) return;
  await unlink(nextTypescriptLink).catch(() => undefined);
  nextTypescriptLink = null;
}

function dockerArgs(metadataPath: string, cold: boolean) {
  const args = [
    "buildx",
    "build",
    "--progress=plain",
    "--platform",
    "linux/amd64",
    "--tag",
    "homarr-benchmark",
    "--tag",
    "homarr-e2e",
    "--load",
    "--metadata-file",
    metadataPath,
  ];
  if (cold) args.push("--no-cache");
  if (process.env.BENCHMARK_DOCKER_CACHE === "gha") {
    args.push(
      "--cache-from",
      `type=gha,scope=${dockerCacheScope}`,
      "--cache-to",
      `type=gha,scope=${dockerCacheScope},mode=max`,
    );
  }
  for (const secret of ["TURBO_API", "TURBO_TEAM", "TURBO_TOKEN", "TURBO_REMOTE_CACHE_SIGNATURE_KEY"]) {
    if (process.env[secret]) args.push("--secret", `id=${secret},env=${secret}`);
  }
  args.push(root);
  return args;
}

async function runDocker() {
  await runPhase("docker-build", "docker", dockerArgs(join(outputDir, "docker-metadata.json"), dockerCold));
  if (mode === "all" || mode === "docker") {
    await runPhase("docker-repeat", "docker", dockerArgs(join(outputDir, "docker-metadata-repeat.json"), false));
  }
  phases.push({
    name: "docker-push",
    command: "skipped (benchmark images are local-only)",
    startedAt: null,
    durationMs: 0,
    exitCode: 0,
    cacheStatus: "not-run",
    log: null,
  });
}

async function runE2E() {
  await runPhase("playwright-install", "pnpm", ["exec", "playwright", "install", "--with-deps", "chromium"]);
  await runPhase("e2e", "pnpm", ["test:e2e"]);
}

let failure: unknown;

try {
  addExternalPhase("checkout", "BENCHMARK_CHECKOUT_MS", "not-applicable");
  addExternalPhase(
    "setup",
    "BENCHMARK_SETUP_MS",
    process.env.BENCHMARK_PNPM_CACHE_HIT === "true" ? "pnpm hit" : "pnpm unknown",
  );
  if (mode === "cold" || mode === "all" || mode === "app-change" || mode === "dependency-change")
    await cleanBuildOutputs();
  if (!argv.has("--skip-install")) {
    if (!(await stat(join(root, ".env")).catch(() => null)))
      await copyFile(join(root, ".env.example"), join(root, ".env"));
    await runPhase("pnpm-install", "pnpm", ["install", "--frozen-lockfile"]);
    workspaceNextVersion = await readWorkspaceNextVersion();
    useWorkspaceNext = nextVersion === "workspace" || nextVersion === workspaceNextVersion;
  }
  if (mode !== "typecheck" && !argv.has("--skip-turbo")) await runTurbo();
  if (mode === "typecheck" || mode === "all") await runTypecheckDiagnostics();
  await prepareNextTypeScript7();
  const profileNext = process.env.BENCHMARK_NEXT_PROFILE !== "false";
  if (mode === "next" || mode === "all" || mode === "cold" || mode === "app-change" || mode === "dependency-change")
    await runNext({ profile: profileNext });
  if (mode === "warm") await runNext({ clean: false, profile: false });
  if (mode === "docker" || mode === "cold" || mode === "all") await runDocker();
  if (mode === "all") await runE2E();
} catch (error) {
  failure = error;
  process.exitCode = 1;
}

await cleanupNextTypeScript7();

await writeResults(failure);

if (process.env.GITHUB_STEP_SUMMARY) {
  const summary = [
    "## Build benchmark",
    "",
    `Mode: \`${mode}\``,
    "",
    "| Phase | Duration | Peak RSS | Cache | Result |",
    "| --- | ---: | ---: | --- | --- |",
    ...phases.map((phase) => {
      const duration = `${(Number(phase.durationMs) / 1000).toFixed(2)}s`;
      const memory = phase.memory as ProcessTreeMemory | null | undefined;
      const peakRss = memory ? `${(memory.peakRssKb / 1024).toFixed(0)} MB` : "n/a";
      const result = Number(phase.exitCode) === 0 ? "passed" : "failed";
      return `| ${phase.name} | ${duration} | ${peakRss} | ${phase.cacheStatus} | ${result} |`;
    }),
    "",
    `Raw results: \`${relative(root, outputDir)}\``,
  ];
  await writeFile(process.env.GITHUB_STEP_SUMMARY, `${summary.join("\n")}\n`, { flag: "a" });
}
