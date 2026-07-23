"use client";

import type { PropsWithChildren } from "react";
import { useState } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { PersistQueryClientProvider } from "@tanstack/react-query-persist-client";

import { isPersistableWidgetQueryKey, queryCacheBuster, queryCachePersistenceMaxAgeMs } from "@homarr/api/query-cache";

import { createWidgetQueryPersister } from "./query-cache-persister";

type PersistedQueryContentProps = PropsWithChildren<{
  client: QueryClient;
}>;

export function PersistedQueryContent({ client, children }: PersistedQueryContentProps) {
  const [persister] = useState(() => createWidgetQueryPersister());

  return (
    <PersistQueryClientProvider
      client={client}
      persistOptions={{
        persister,
        buster: queryCacheBuster,
        maxAge: queryCachePersistenceMaxAgeMs,
        dehydrateOptions: {
          shouldDehydrateQuery: (query) =>
            query.state.status === "success" && isPersistableWidgetQueryKey(query.queryKey),
        },
      }}
    >
      {children}
    </PersistQueryClientProvider>
  );
}
