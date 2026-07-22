// @vitest-environment node

import { describe, expect, test, vi } from "vitest";

import type { Session } from "@homarr/auth";
import { createDb } from "@homarr/db/test";

import { updateCheckerRouter } from "../update-checker";

const mocks = vi.hoisted(() => ({
  getDataAsync: vi.fn(),
}));

vi.mock("@homarr/request-handler/update-checker", () => ({
  updateCheckerRequestHandler: {
    handler: () => ({ getDataAsync: mocks.getDataAsync }),
  },
}));

vi.mock("@homarr/core/infrastructure/logs", () => ({
  createLogger: () => ({ error: vi.fn() }),
}));

const adminSession = {
  user: {
    id: "admin",
    permissions: ["admin"],
    colorScheme: "light",
  },
  expires: new Date().toISOString(),
} satisfies Session;

describe("getAvailableUpdates", () => {
  test("returns an empty list when the update provider fails", async () => {
    mocks.getDataAsync.mockRejectedValueOnce(new Error("GitHub unavailable"));
    const caller = updateCheckerRouter.createCaller({
      db: createDb(),
      deviceType: undefined,
      session: adminSession,
    });

    await expect(caller.getAvailableUpdates()).resolves.toEqual([]);
  });
});
