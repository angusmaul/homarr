"use client";

import dynamic from "next/dynamic";
import { ActionIcon, Loader } from "@mantine/core";

import { useSession } from "@homarr/auth/client";
import { useEditMode } from "@homarr/boards/edit-mode";

import type { SectionItem } from "~/app/[locale]/boards/_types";

export interface BoardItemMenuProps {
  offset: number;
  item: SectionItem;
  resetErrorBoundary?: () => void;
}

const LazyBoardItemMenuContent = dynamic(
  () => import("./item-menu-content").then(({ BoardItemMenuContent }) => BoardItemMenuContent),
  {
    loading: () => (
      <ActionIcon variant="default" radius="xl" pos="absolute" top={4} right={4} style={{ zIndex: 10 }} disabled>
        <Loader size="1rem" />
      </ActionIcon>
    ),
  },
);

export const BoardItemMenu = (props: BoardItemMenuProps) => {
  const { data: session } = useSession();
  const [isEditMode] = useEditMode();
  if (!session || !isEditMode) return null;

  return <LazyBoardItemMenuContent {...props} />;
};
