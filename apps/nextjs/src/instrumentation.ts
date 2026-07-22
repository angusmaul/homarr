export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  // Keep `next dev` focused on the UI. The task runner and WebSocket server
  // are expensive to compile and are already separate processes in the root
  // `start` script. The production standalone image still embeds them.
  const shouldStartEmbeddedServices =
    process.env.NODE_ENV === "production"
      ? process.env.HOMARR_EMBEDDED_SERVICES !== "false"
      : process.env.HOMARR_EMBEDDED_SERVICES === "true";

  if (!shouldStartEmbeddedServices) return;

  await import("@homarr/tasks");
  await import("@homarr/websocket");
}
