// Importing env files here to validate on build
import "@homarr/auth/env";
import "@homarr/core/infrastructure/db/env";
import "@homarr/common/env";
import "@homarr/core/infrastructure/logs/env";
import "@homarr/docker/env";

import type { NextConfig } from "next";
import { availableParallelism } from "node:os";
import createNextIntlPlugin from "next-intl/plugin";

// Package path does not work... so we need to use relative path
const withNextIntl = createNextIntlPlugin({
  requestConfig: "../../packages/translation/src/request.ts",
});
const useDevServiceAliases = process.env.NODE_ENV === "development" && process.env.HOMARR_EMBEDDED_SERVICES !== "true";
const useDevStrictMode = process.env.NODE_ENV !== "development" || process.env.HOMARR_DEV_STRICT_MODE !== "false";
const useTypeScriptCli = process.env.HOMARR_USE_TYPESCRIPT_CLI !== "false";
const transpileWorkspacePackages = process.env.HOMARR_TRANSPILE_WORKSPACE_PACKAGES !== "false";
const optimizePackageImports = process.env.HOMARR_OPTIMIZE_PACKAGE_IMPORTS !== "false";
const benchmarkDistDir = process.env.HOMARR_NEXT_DIST_DIR;
const configuredBuildCpus = Number(process.env.HOMARR_NEXT_BUILD_CPUS);
const buildCpus =
  Number.isInteger(configuredBuildCpus) && configuredBuildCpus > 0
    ? configuredBuildCpus
    : Math.max(1, Math.min(4, availableParallelism() - 1));
const prerenderSourceMaps = process.env.HOMARR_NEXT_PRERENDER_SOURCE_MAPS;
const turbopackMemoryEviction = (() => {
  const value = process.env.HOMARR_TURBOPACK_MEMORY_EVICTION;
  if (value === "full" || value === "auto") return value;
  if (value === "false") return false;
  return undefined;
})();
const turbopackPluginRuntimeStrategy = (() => {
  const value = process.env.HOMARR_TURBOPACK_PLUGIN_RUNTIME_STRATEGY;
  if (value === "workerThreads" || value === "childProcesses") return value;
  return process.env.NODE_ENV === "development" ? "workerThreads" : undefined;
})();

// Next 16.3 preview adds this option for the TypeScript 7 native compiler. Keep
// it enabled for the TypeScript 7 toolchain. The environment switch remains
// available only for controlled benchmark/fallback runs.
type HomarrExperimentalConfig = NonNullable<NextConfig["experimental"]> & {
  useTypeScriptCli?: boolean;
};

type HomarrNextConfig = NextConfig & {
  agentRules?: boolean;
};

const experimental: HomarrExperimentalConfig = {
  optimizePackageImports: optimizePackageImports ? ["@mantine/core", "@mantine/hooks", "@tabler/icons-react"] : [],
  serverComponentsHmrCache: process.env.HOMARR_SERVER_COMPONENTS_HMR_CACHE !== "false",
  turbopackFileSystemCacheForDev: process.env.HOMARR_TURBOPACK_FS_CACHE !== "false",
  turbopackFileSystemCacheForBuild: process.env.NEXT_BUILD_FS_CACHE === "true",
  webpackMemoryOptimizations: true,
  cpus: buildCpus,
  ...(turbopackMemoryEviction === undefined ? {} : { turbopackMemoryEviction }),
  ...(turbopackPluginRuntimeStrategy === undefined ? {} : { turbopackPluginRuntimeStrategy }),
  ...(useTypeScriptCli ? { useTypeScriptCli: true } : {}),
};

const nextConfig: HomarrNextConfig = {
  // Preview releases otherwise write AGENTS.md and CLAUDE.md into the app on
  // every developer machine and benchmark checkout.
  agentRules: false,
  env: {
    HOMARR_VERSION: process.env.HOMARR_VERSION ?? "unknown",
  },
  ...(benchmarkDistDir === undefined ? {} : { distDir: benchmarkDistDir }),
  ...(prerenderSourceMaps === "true" || prerenderSourceMaps === "false"
    ? { enablePrerenderSourceMaps: prerenderSourceMaps === "true" }
    : {}),
  output: "standalone",
  reactStrictMode: useDevStrictMode,
  // Keep HMR working when the browser resolves localhost to IPv4 or IPv6.
  allowedDevOrigins: ["localhost", "127.0.0.1", "[::1]"],
  // react compiler breaks mantine-react-table, so disabled for now
  //reactCompiler: true,
  /** We already typecheck with Turbo; do not repeat the full check during `next build`. */
  typescript: { ignoreBuildErrors: true },
  /**
   * dockerode is required in the external server packages because of https://github.com/homarr-labs/homarr/issues/612
   * isomorphic-dompurify and jsdom are required, see https://github.com/kkomelin/isomorphic-dompurify/issues/356
   */
  serverExternalPackages: ["dockerode", "isomorphic-dompurify", "jsdom", "better-sqlite3"],
  experimental,
  turbopack: {
    ...(useDevServiceAliases
      ? {
          resolveAlias: {
            "@homarr/tasks": "./src/instrumentation-noop.ts",
            "@homarr/websocket": "./src/instrumentation-noop.ts",
          },
        }
      : {}),
    // ponytail: known Turbopack NFT warning from path.join(process.cwd(), …) in
    // src/app/api/backup/{route,shared}.ts. No working placement in 16.2.x
    // (see vercel/next.js#95125). Suppress until upstream fix lands.
    ignoreIssue: [
      {
        path: "**/*",
        title: "Encountered unexpected file in NFT list",
      },
      {
        path: "**",
        title: "unexpected export *",
        description: /node:crypto/,
      },
    ],
  },
  transpilePackages: transpileWorkspacePackages
    ? ["@homarr/ui", "@homarr/notifications", "@homarr/modals", "@homarr/spotlight", "@homarr/widgets"]
    : [],
  images: {
    localPatterns: [
      {
        pathname: "/**",
        search: "",
      },
    ],
  },
  // skipcq: JS-0116
  // eslint-disable-next-line @typescript-eslint/require-await,no-restricted-syntax
  async headers() {
    return [
      {
        source: "/sw.js",
        headers: [
          { key: "Content-Type", value: "application/javascript; charset=utf-8" },
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "Content-Security-Policy", value: "default-src 'self'; script-src 'self'" },
        ],
      },
      {
        source: "/(.*)", // Apply CSP to all routes
        headers: [
          {
            key: "Content-Security-Policy",
            // worker-src / media-src with blob: is necessary for video.js, see https://github.com/homarr-labs/homarr/issues/3912 and https://stackoverflow.com/questions/65792855/problem-with-video-js-and-content-security-policy-csp
            value: `
              default-src 'self';
              script-src * 'unsafe-inline' 'unsafe-eval';
              worker-src * blob:;
              base-uri 'self';
              connect-src *;
              style-src * 'unsafe-inline'; 
              frame-ancestors *;
              frame-src *;
              form-action 'self';
              img-src * data:;
              font-src * data:;
              media-src * data: blob:;
            `
              .replace(/\s{2,}/g, " ")
              .trim(),
          },
        ],
      },
    ];
  },
};

export default withNextIntl(nextConfig);
