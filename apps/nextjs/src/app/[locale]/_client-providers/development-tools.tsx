"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { TanStackDevtools } from "@tanstack/react-devtools";
import type { TanStackDevtoolsReactPlugin } from "@tanstack/react-devtools";
import { useQueryClient } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import { ReactQueryDevtoolsPanel } from "@tanstack/react-query-devtools";

const valueStyle = {
  fontFamily: "monospace",
  overflowWrap: "anywhere",
} as const;

const metricStyle = {
  background: "color-mix(in srgb, currentColor 4%, transparent)",
  border: "1px solid color-mix(in srgb, currentColor 18%, transparent)",
  borderRadius: 8,
  padding: 12,
} as const;

interface QueryDiagnostics {
  active: number;
  errors: number;
  fetching: number;
  pendingMutations: number;
  stale: number;
  total: number;
}

const readQueryDiagnostics = (queryClient: QueryClient): QueryDiagnostics => {
  const queries = queryClient.getQueryCache().getAll();
  const mutations = queryClient.getMutationCache().getAll();

  return {
    active: queries.filter((query) => query.getObserversCount() > 0).length,
    errors: queries.filter((query) => query.state.status === "error").length,
    fetching: queries.filter((query) => query.state.fetchStatus === "fetching").length,
    pendingMutations: mutations.filter((mutation) => mutation.state.status === "pending").length,
    stale: queries.filter((query) => query.isStale()).length,
    total: queries.length,
  };
};

const readBoardHydration = () => {
  if (document.querySelector("[data-homarr-dev-benchmark-board]") === null) {
    return "not mounted";
  }
  if (process.env.NEXT_PUBLIC_HOMARR_DEV_PERF !== "true") {
    return "instrumentation disabled";
  }

  const mark = performance.getEntriesByName("homarr-board-hydrated").at(-1);
  return mark === undefined ? "waiting" : `${Math.round(mark.startTime)} ms`;
};

const Metric = ({ label, value }: { label: string; value: number }) => (
  <div style={metricStyle}>
    <div style={{ fontSize: 12, opacity: 0.7 }}>{label}</div>
    <output style={{ ...valueStyle, display: "block", fontSize: 22, fontWeight: 600, marginTop: 4 }}>{value}</output>
  </div>
);

const HomarrDevtoolsPanel = () => {
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const [queryDiagnostics, setQueryDiagnostics] = useState(() => readQueryDiagnostics(queryClient));
  const [boardHydration, setBoardHydration] = useState("not mounted");

  useEffect(() => {
    const update = () => setQueryDiagnostics(readQueryDiagnostics(queryClient));
    const unsubscribeQueries = queryClient.getQueryCache().subscribe(update);
    const unsubscribeMutations = queryClient.getMutationCache().subscribe(update);
    update();

    return () => {
      unsubscribeQueries();
      unsubscribeMutations();
    };
  }, [queryClient]);

  useEffect(() => {
    const update = () => setBoardHydration(readBoardHydration());
    update();
    window.addEventListener("homarr:board-hydrated", update);

    return () => window.removeEventListener("homarr:board-hydrated", update);
  }, [pathname]);

  return (
    <section data-homarr-devtools-panel style={{ fontFamily: "system-ui, sans-serif", padding: 16 }}>
      <header style={{ marginBottom: 16 }}>
        <h2 style={{ margin: 0 }}>Homarr diagnostics</h2>
        <p style={{ marginBlock: "4px 0", opacity: 0.7 }}>Live application state for this browser tab.</p>
      </header>
      <div
        style={{
          display: "grid",
          gap: 8,
          gridTemplateColumns: "repeat(auto-fit, minmax(100px, 1fr))",
          marginBottom: 20,
        }}
      >
        <Metric label="Queries" value={queryDiagnostics.total} />
        <Metric label="Active" value={queryDiagnostics.active} />
        <Metric label="Fetching" value={queryDiagnostics.fetching} />
        <Metric label="Stale" value={queryDiagnostics.stale} />
        <Metric label="Errors" value={queryDiagnostics.errors} />
        <Metric label="Mutations" value={queryDiagnostics.pendingMutations} />
      </div>
      <dl style={{ display: "grid", gridTemplateColumns: "max-content 1fr", gap: "8px 16px", margin: 0 }}>
        <dt>Runtime</dt>
        <dd style={{ ...valueStyle, margin: 0 }}>development</dd>
        <dt>Route</dt>
        <dd style={{ ...valueStyle, margin: 0 }}>{pathname}</dd>
        <dt>tRPC logging</dt>
        <dd style={{ ...valueStyle, margin: 0 }}>
          {process.env.NEXT_PUBLIC_HOMARR_TRPC_LOGGING === "true" ? "enabled" : "disabled"}
        </dd>
        <dt>Widget cache</dt>
        <dd style={{ ...valueStyle, margin: 0 }}>
          {process.env.NEXT_PUBLIC_HOMARR_PERSIST_WIDGET_CACHE === "true" ? "persistent" : "memory only"}
        </dd>
        <dt>Board hydration</dt>
        <dd style={{ ...valueStyle, margin: 0 }}>{boardHydration}</dd>
      </dl>
    </section>
  );
};

const developmentToolsPlugins = [
  {
    id: "tanstack-query",
    name: "TanStack Query",
    render: () => <ReactQueryDevtoolsPanel />,
  },
  {
    id: "homarr-diagnostics",
    name: "Homarr",
    defaultOpen: true,
    render: () => <HomarrDevtoolsPanel />,
  },
] satisfies TanStackDevtoolsReactPlugin[];

export const DevelopmentTools = () => (
  <TanStackDevtools config={{ position: "bottom-right" }} plugins={developmentToolsPlugins} />
);
