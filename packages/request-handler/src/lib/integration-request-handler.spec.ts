import { describe, expect, test, vi } from "vitest";

import { createIntegrationRequestHandler } from "./integration-request-handler";

type TestIntegration = Parameters<
  ReturnType<typeof createIntegrationRequestHandler<unknown, "adGuardHome", Record<string, never>>>["handler"]
>[0];

const integration = (id: string, secret: string) =>
  ({
    id,
    kind: "adGuardHome",
    name: id,
    url: "https://example.com",
    externalUrl: null,
    decryptedSecrets: [{ kind: "password", value: secret }],
  }) as TestIntegration;

describe("createIntegrationRequestHandler", () => {
  test("deduplicates without including integration secrets in the cache key", async () => {
    const requestAsync = vi.fn(async (current: ReturnType<typeof integration>) => current);
    const handler = createIntegrationRequestHandler({
      requestAsync,
      cacheTtlMs: 60_000,
    });

    const first = await handler.handler(integration("same-id", "first-secret"), {}).getDataAsync();
    const second = await handler.handler(integration("same-id", "replacement-secret"), {}).getDataAsync();

    expect(second.data).toEqual(first.data);
    expect(second.timestamp).toEqual(first.timestamp);
    expect(requestAsync).toHaveBeenCalledTimes(1);
  });

  test("uses the current integration object after cache invalidation", async () => {
    const requestAsync = vi.fn(
      async (current: { decryptedSecrets: Array<{ value: string }> }) => current.decryptedSecrets[0]?.value,
    );
    const handler = createIntegrationRequestHandler({
      requestAsync,
      cacheTtlMs: 60_000,
    });

    await expect(handler.handler(integration("same-id", "first-secret"), {}).getDataAsync()).resolves.toMatchObject({
      data: "first-secret",
    });
    handler.invalidateCache();
    await expect(
      handler.handler(integration("same-id", "replacement-secret"), {}).getDataAsync(),
    ).resolves.toMatchObject({ data: "replacement-secret" });

    expect(requestAsync).toHaveBeenCalledTimes(2);
  });

  test("bounds cached integration responses by default", async () => {
    const requestAsync = vi.fn(async (current: ReturnType<typeof integration>) => current.id);
    const handler = createIntegrationRequestHandler({
      requestAsync,
      cacheTtlMs: 60_000,
    });

    for (let index = 0; index <= 100; index += 1) {
      await handler.handler(integration(`integration-${index}`, `secret-${index}`), {}).getDataAsync();
    }
    await handler.handler(integration("integration-0", "replacement-secret"), {}).getDataAsync();

    expect(requestAsync).toHaveBeenCalledTimes(102);
  });
});
