import { afterEach, describe, expect, test, vi } from "vitest";

import { unregisterStaleServiceWorkerAsync } from "./service-worker-registration";

const originalServiceWorker = Object.getOwnPropertyDescriptor(navigator, "serviceWorker");

afterEach(() => {
  if (originalServiceWorker) {
    Object.defineProperty(navigator, "serviceWorker", originalServiceWorker);
  } else {
    Reflect.deleteProperty(navigator, "serviceWorker");
  }
});

describe("unregisterStaleServiceWorkerAsync", () => {
  test("unregisters the root service worker", async () => {
    const unregister = vi.fn().mockResolvedValue(true);
    const getRegistration = vi.fn().mockResolvedValue({ unregister });
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: { getRegistration },
    });

    await unregisterStaleServiceWorkerAsync();

    expect(getRegistration).toHaveBeenCalledWith("/");
    expect(unregister).toHaveBeenCalledOnce();
  });

  test("does nothing when no service worker is registered", async () => {
    const getRegistration = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: { getRegistration },
    });

    await expect(unregisterStaleServiceWorkerAsync()).resolves.toBeUndefined();
    expect(getRegistration).toHaveBeenCalledWith("/");
  });
});
