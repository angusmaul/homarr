import { describe, expect, it } from "vitest";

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

describe("development benchmark measurements", () => {
  it("parses Next duration units without truncating seconds", () => {
    expect(parseDuration("1.2", "s")).toBe(1200);
    expect(parseDuration("197", "ms")).toBe(197);
  });

  it("preserves cookie values containing equals signs", () => {
    expect(parseCookiePair("session=header.payload=signature==")).toEqual(["session", "header.payload=signature=="]);
    expect(parseCookiePair("invalid-cookie")).toBeNull();
  });

  it("extracts request, proxy, and application timings for the requested route", () => {
    const output = "GET /api/health/ready 200 in 1.2s (proxy.ts: 812ms, next.js: 380ms, application-code: 8ms)";

    expect(requestTiming(output, "http://127.0.0.1:3142/api/health/ready")).toEqual({
      totalMs: 1200,
      proxyMs: 812,
      frameworkMs: 380,
      applicationMs: 8,
    });
    expect(requestTiming(output, "http://127.0.0.1:3142/api/health")).toBeNull();
  });

  it("uses the latest matching compile line and supports seconds", () => {
    expect(
      compileDuration("✓ Compiled /dashboard in 14.6s\nGET /dashboard 200 in 15s (next.js: 14.6s)", "/dashboard"),
    ).toBe(14600);
  });

  it("does not parse a progress ellipsis in a route name as a duration", () => {
    expect(compileDuration("○ Compiling /[locale]/auth/login ...", "/auth/login")).toBeNull();
  });

  it("normalizes tRPC input payloads before counting duplicates", () => {
    const first = "/api/trpc/board.get?batch=1&input=%7B%22json%22%3A1%7D";
    const second = "/api/trpc/board.get?batch=1&input=%7B%22json%22%3A2%7D";

    expect(normalizeTrpcPath(first)).toBe("/api/trpc/board.get?batch=1");
    expect(countDuplicateTrpcPaths([first, second, "/api/trpc/user.get"])).toBe(1);
  });

  it("reports median, p95, deviation, and high outliers", () => {
    expect(summarize([1, 2, 3, 4, 5, 6, 100])).toEqual({
      count: 7,
      medianMs: 4,
      p95Ms: 100,
      standardDeviationMs: 34,
      outliersMs: [100],
    });
    expect(summarize([null, -1, undefined])).toEqual({
      count: 0,
      medianMs: null,
      p95Ms: null,
      standardDeviationMs: null,
      outliersMs: [],
    });
  });

  it("does not accept redirects or missing compile evidence as a cold route result", () => {
    expect(
      validateRouteMeasurement(
        {
          status: 307,
          durationMs: 12,
          serverRequestMs: 12,
          frameworkMs: null,
          routeCompileMs: null,
          proxyCompileMs: null,
        },
        { label: "cold synthetic route" },
      ),
    ).toEqual([
      "cold synthetic route: expected HTTP 200, received 307",
      "cold synthetic route: no proxy or route compilation line was observed",
    ]);
  });

  it("accepts framework timing as compile evidence when Next omits a compile line", () => {
    expect(
      validateRouteMeasurement(
        {
          status: 200,
          durationMs: 1200,
          serverRequestMs: 1200,
          frameworkMs: 380,
          routeCompileMs: null,
          proxyCompileMs: null,
        },
        { label: "cold health route" },
      ),
    ).toEqual([]);
  });

  it("terminates the whole detached process group on POSIX", () => {
    expect(processTerminationTarget(1234, "darwin")).toBe(-1234);
    expect(processTerminationTarget(1234, "linux")).toBe(-1234);
    expect(processTerminationTarget(1234, "win32")).toBe(1234);
  });

  it("preserves nested failure causes", () => {
    expect(describeError(new Error("fetch failed", { cause: new Error("connection reset") }))).toBe(
      "fetch failed; cause: connection reset",
    );
  });

  it("requires board hydration and interaction for an authenticated browser scenario", () => {
    expect(
      validateBrowserMeasurement(
        {
          responseStatus: 200,
          responseMs: 100,
          domContentLoadedMs: 120,
          boardHydratedMs: null,
          firstInteractionMs: null,
        },
        { label: "cold board", measureBoard: true },
      ),
    ).toEqual(["cold board: board hydration marker is missing", "cold board: first interaction timing is missing"]);
  });

  it("fails an explicitly configured HMR scenario when no refresh completes", () => {
    expect(validateHmrMeasurement({ editToReadyMs: null }, "hmr 1")).toEqual([
      "hmr 1: HMR completion timing is missing",
    ]);
  });
});
