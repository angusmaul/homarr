"use client";

import type { MutableRefObject, ReactNode } from "react";
import dynamic from "next/dynamic";

import { useSession } from "@homarr/auth/client";
import { useSettings } from "@homarr/settings";

import type { SectionItem } from "~/app/[locale]/boards/_types";

export interface WidgetContextMenuProps {
  item: SectionItem;
  widgetStateRef: MutableRefObject<Record<string, unknown> | null>;
  children: ReactNode;
}

const LazyWidgetContextMenuContent = dynamic(() =>
  import("./widget-context-menu-content").then(({ WidgetContextMenuContent }) => WidgetContextMenuContent),
);

export const WidgetContextMenu = (props: WidgetContextMenuProps) => {
  const { data: session } = useSession();
  const settings = useSettings();
  if (!session || !settings.enableRightClickOnWidgets) return <>{props.children}</>;

  return <LazyWidgetContextMenuContent {...props} />;
};
