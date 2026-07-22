"use client";

import dynamic from "next/dynamic";

export const LazySpotlight = dynamic(() => import("@homarr/spotlight/component").then(({ Spotlight }) => Spotlight), {
  ssr: false,
});
