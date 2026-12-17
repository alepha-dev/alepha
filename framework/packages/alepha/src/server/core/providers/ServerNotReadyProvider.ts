import { $hook, $inject, Alepha } from "alepha";

import { ServerNotReadyError } from "../errors/ServerNotReadyError.ts";
import { ServerHealthProvider } from "./ServerHealthProvider.ts";

/**
 * On every request, this provider checks if the server is ready.
 *
 * If the server is not ready, it responds with a 503 status code and a message indicating that the server is not ready yet.
 *
 * The response also includes a `Retry-After` header indicating that the client should retry after 5 seconds.
 */
export class ServerNotReadyProvider {
  protected readonly alepha = $inject(Alepha);

  public readonly onRequest = $hook({
    on: "server:request:before",
    priority: "first",
    handler: ({ request: { reply, url } }) => {
      if (this.alepha.isReady()) {
        return;
      }
      // Liveness answers whatever the lifecycle: a liveness probe sent a 503
      // while migrations run would restart the pod in a loop.
      if (url.pathname === ServerHealthProvider.LIVENESS_PATH) {
        return;
      }

      reply.headers["retry-after"] = "5"; // Retry after 5 seconds

      // A `ServerNotReadyError`, not a bare 503: the server logs it below
      // `error` and an error reporter skips it, since a probe polling a
      // starting app meets it by design (#Q5330).
      throw new ServerNotReadyError();
    },
  });
}
