"use client";

import type { ComponentType } from "react";
import dynamic from "next/dynamic";
import type { Loader } from "next/dynamic";
import { Center, Loader as UiLoader } from "@mantine/core";

import type { WidgetKind } from "@homarr/definitions";

import type { WidgetComponentProps } from "./definition";
import { loadWidgetModule } from "./manifest";

const loadedComponents = new Map<WidgetKind, ComponentType<WidgetComponentProps<WidgetKind>>>();

export const loadWidgetDynamic = <TKind extends WidgetKind>(kind: TKind) => {
  const existingComponent = loadedComponents.get(kind);
  if (existingComponent) return existingComponent as ComponentType<WidgetComponentProps<TKind>>;

  const componentLoader = (() =>
    loadWidgetModule(kind).then(({ componentLoader: loadComponent }) => loadComponent())) as Loader<
    WidgetComponentProps<TKind>
  >;
  const newlyLoadedComponent = dynamic<WidgetComponentProps<TKind>>(componentLoader, {
    loading: () => (
      <Center w="100%" h="100%">
        <UiLoader />
      </Center>
    ),
  });

  loadedComponents.set(kind, newlyLoadedComponent as ComponentType<WidgetComponentProps<WidgetKind>>);
  return newlyLoadedComponent;
};
