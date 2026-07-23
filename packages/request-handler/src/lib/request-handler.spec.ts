import { describe, expect, test, vi } from "vitest";

import { createRequestHandler } from "./request-handler";

describe("createRequestHandler", () => {
  test("does not retain responses when caching is disabled", async () => {
    const requestAsync = vi.fn(async ({ value }: { value: string }) => value);
    const requestHandler = createRequestHandler({ requestAsync, cacheTtlMs: 0 });
    const handler = requestHandler.handler({ value: "fresh" });

    await expect(handler.getDataAsync()).resolves.toMatchObject({ data: "fresh" });
    await expect(handler.getDataAsync()).resolves.toMatchObject({ data: "fresh" });

    expect(requestAsync).toHaveBeenCalledTimes(2);
  });

  test("deduplicates concurrent requests when response caching is disabled", async () => {
    let resolveRequest: ((value: string) => void) | undefined;
    const requestAsync = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveRequest = resolve;
        }),
    );
    const handler = createRequestHandler({ requestAsync, cacheTtlMs: 0 }).handler({});

    const first = handler.getDataAsync();
    const second = handler.getDataAsync();
    resolveRequest?.("shared");

    await expect(Promise.all([first, second])).resolves.toEqual([
      expect.objectContaining({ data: "shared" }),
      expect.objectContaining({ data: "shared" }),
    ]);
    expect(requestAsync).toHaveBeenCalledTimes(1);
  });

  test("evicts the oldest response when the configured entry limit is reached", async () => {
    const requestAsync = vi.fn(async ({ value }: { value: string }) => value);
    const requestHandler = createRequestHandler({ requestAsync, cacheTtlMs: 60_000, maxCacheEntries: 2 });

    await requestHandler.handler({ value: "first" }).getDataAsync();
    await requestHandler.handler({ value: "second" }).getDataAsync();
    await requestHandler.handler({ value: "third" }).getDataAsync();
    await requestHandler.handler({ value: "first" }).getDataAsync();
    await requestHandler.handler({ value: "third" }).getDataAsync();

    expect(requestAsync).toHaveBeenCalledTimes(4);
  });

  test("does not restore stale data or remove a replacement request after invalidation", async () => {
    const resolvers: Array<(value: string) => void> = [];
    const requestAsync = vi.fn(
      async () =>
        await new Promise<string>((resolve) => {
          resolvers.push(resolve);
        }),
    );
    const requestHandler = createRequestHandler({ requestAsync, cacheTtlMs: 60_000 });

    const staleRequest = requestHandler.handler({ key: "same" }).getDataAsync();
    requestHandler.invalidateCache();
    const replacementRequest = requestHandler.handler({ key: "same" }).getDataAsync();

    resolvers[0]?.("stale");
    await expect(staleRequest).resolves.toMatchObject({ data: "stale" });

    const deduplicatedReplacement = requestHandler.handler({ key: "same" }).getDataAsync();
    expect(requestAsync).toHaveBeenCalledTimes(2);

    resolvers[1]?.("fresh");
    await expect(replacementRequest).resolves.toMatchObject({ data: "fresh" });
    await expect(deduplicatedReplacement).resolves.toMatchObject({ data: "fresh" });
    await expect(requestHandler.handler({ key: "same" }).getDataAsync()).resolves.toMatchObject({ data: "fresh" });
    expect(requestAsync).toHaveBeenCalledTimes(2);
  });

  test("evicts unrelated expired entries while preserving stale-on-error fallback", async () => {
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_000);
    const requestAsync = vi.fn(async ({ value }: { value: string }) => {
      if (value === "fallback" && requestAsync.mock.calls.length > 2) throw new Error("offline");
      return value;
    });
    const requestHandler = createRequestHandler({
      requestAsync,
      cacheTtlMs: 100,
      fallbackToStaleOnError: true,
      maxCacheEntries: 2,
    });

    await requestHandler.handler({ value: "expired" }).getDataAsync();
    const fallback = await requestHandler.handler({ value: "fallback" }).getDataAsync();
    nowSpy.mockReturnValue(1_101);

    await expect(requestHandler.handler({ value: "fallback" }).getDataAsync()).resolves.toEqual(fallback);
    await requestHandler.handler({ value: "new" }).getDataAsync();
    await requestHandler.handler({ value: "expired" }).getDataAsync();

    expect(requestAsync).toHaveBeenCalledTimes(5);
    nowSpy.mockRestore();
  });
});
