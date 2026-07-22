"use client";

import dynamic from "next/dynamic";

import type { WidgetKind } from "@homarr/definitions";
import { createModal, modalSizeForm } from "@homarr/modals";

import type { ModalProps } from "./widget-edit-modal-content";

export type { WidgetEditModalState } from "./widget-edit-modal-content";

const WidgetEditModalContent = dynamic(
  () => import("./widget-edit-modal-content").then(({ WidgetEditModalContent: Content }) => Content),
  { ssr: false },
);

export const WidgetEditModal = createModal<ModalProps<WidgetKind>>(({ actions, innerProps }) => (
  <WidgetEditModalContent actions={actions} innerProps={innerProps} />
)).withOptions({
  keepMounted: true,
  defaultTitle(t) {
    return t("item.edit.title");
  },
  size: modalSizeForm,
});
