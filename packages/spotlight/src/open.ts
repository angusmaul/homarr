"use client";

import { mediaRequestSearchEvent, spotlightActions } from "./spotlight-store";

export const openSpotlight = spotlightActions.open;
export { mediaRequestSearchEvent };

export interface OpenMediaRequestSearchOptions {
  integrationIds?: string[];
  query?: string;
}

let pendingMediaRequestSearch: OpenMediaRequestSearchOptions | null = null;

export const consumePendingMediaRequestSearch = () => {
  const pending = pendingMediaRequestSearch;
  pendingMediaRequestSearch = null;
  return pending;
};

export const openMediaRequestSearch = (options: OpenMediaRequestSearchOptions = {}) => {
  pendingMediaRequestSearch = options;

  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent<OpenMediaRequestSearchOptions>(mediaRequestSearchEvent, { detail: options }));
  }

  spotlightActions.open();
};
