import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const bundler = process.env.HOMARR_NEXT_BUILD_BUNDLER ?? "default";
if (!["default", "turbopack", "webpack"].includes(bundler)) {
  throw new Error("HOMARR_NEXT_BUILD_BUNDLER must be default, turbopack, or webpack");
}

const nextBin = resolve(process.cwd(), "../../node_modules/next/dist/bin/next");
const args = [nextBin, "build"];
if (bundler !== "default") args.push(`--${bundler}`);

const result = spawnSync(process.execPath, args, {
  cwd: process.cwd(),
  env: process.env,
  stdio: "inherit",
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
