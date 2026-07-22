"use client";

import { usePathname } from "next/navigation";
import { TanStackDevtools } from "@tanstack/react-devtools";
import { ReactQueryDevtoolsPanel } from "@tanstack/react-query-devtools";

const valueStyle = {
  fontFamily: "monospace",
  overflowWrap: "anywhere",
} as const;

const HomarrDevtoolsPanel = () => {
  const pathname = usePathname();

  return (
    <section style={{ fontFamily: "system-ui, sans-serif", padding: 16 }}>
      <h2 style={{ marginBlock: "0 16px" }}>Homarr</h2>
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
      </dl>
    </section>
  );
};

export const DevelopmentTools = () => (
  <TanStackDevtools
    config={{ position: "bottom-right" }}
    plugins={[
      {
        name: "TanStack Query",
        render: <ReactQueryDevtoolsPanel />,
      },
      {
        name: "Homarr",
        render: <HomarrDevtoolsPanel />,
      },
    ]}
  />
);
