"use client";

import { mediaRequestSearchEvent, spotlightActions } from "./spotlight-store";

export const openSpotlight = spotlightActions.open;
export { mediaRequestSearchEvent };

export interface OpenMediaRequestSearchOptions {
  integrationIds?: string[];
  query?: string;
}

export const openMediaRequestSearch = (options: OpenMediaRequestSearchOptions = {}) => {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent<OpenMediaRequestSearchOptions>(mediaRequestSearchEvent, { detail: options }));
  }

  spotlightActions.open();
};
