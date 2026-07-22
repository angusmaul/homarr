"use client";

import { useEffect } from "react";

export const unregisterStaleServiceWorkerAsync = async () => {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;

  const registration = await navigator.serviceWorker.getRegistration("/");
  await registration?.unregister();
};

export const ServiceWorkerRegistration = () => {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production") {
      unregisterStaleServiceWorkerAsync().catch((error: unknown) => {
        console.error("Failed to unregister stale service worker", error);
      });
      return;
    }
    if (!("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" }).catch((error) => {
      console.error("Service worker registration failed", error);
    });
  }, []);

  return null;
};
