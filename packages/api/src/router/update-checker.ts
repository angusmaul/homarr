import { updateCheckerRequestHandler } from "@homarr/request-handler/update-checker";

import { createTRPCRouter, permissionRequiredProcedure } from "../trpc";

export const updateCheckerRouter = createTRPCRouter({
  getAvailableUpdates: permissionRequiredProcedure.requiresPermission("admin").query(async () => {
    try {
      const handler = updateCheckerRequestHandler.handler({});
      const data = await handler.getDataAsync();
      return data.data.availableUpdates;
    } catch {
      // The request handler logs provider failures and preserves stale data when available.
      return []; // An empty list hides the indicator without violating TanStack Query's data contract.
    }
  }),
});
