import { cache } from "react";

import { makeQueryClient } from "./shared";

// Keep server-side hydration from importing the tRPC router. Pages that need
// the caller still import `@homarr/api/server`; board hydration only needs a
// query client and should remain independent of every API router.
export const getQueryClient = cache(makeQueryClient);
