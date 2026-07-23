import { fetch } from "undici";

import { extractErrorMessage } from "@homarr/common";
import { UndiciHttpAgent } from "@homarr/core/infrastructure/http";
import { withTimeoutAsync } from "@homarr/core/infrastructure/http/timeout";
import { createLogger } from "@homarr/core/infrastructure/logs";
import { ErrorWithMetadata } from "@homarr/core/infrastructure/logs/error";

const logger = createLogger({ module: "ping" });
const pingAgent = new UndiciHttpAgent({
  connect: {
    rejectUnauthorized: false,
  },
});

export const sendPingRequestAsync = async (url: string) => {
  try {
    const start = performance.now();
    return await withTimeoutAsync(async (signal) => {
      return await fetch(url, {
        // Ping should always work, even with untrusted certificates. Reuse the
        // dispatcher so polling does not leave one connection pool per request
        // waiting for garbage collection.
        dispatcher: pingAgent,
        signal,
      });
    }).then((response) => {
      const end = performance.now();
      const durationMs = end - start;
      return { statusCode: response.status, durationMs };
    });
  } catch (error) {
    logger.error(new ErrorWithMetadata("Failed to send ping request", { url }, { cause: error }));
    return {
      error: extractErrorMessage(error),
    };
  }
};
