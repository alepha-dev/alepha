import { $env, $hook, $inject, Alepha, type Infer, z } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";

import { ServerProvider } from "./ServerProvider.ts";
import { ServerRouterProvider } from "./ServerRouterProvider.ts";

/**
 * Minimal Bun server surface a WebSocket handler uses during an upgrade.
 *
 * Kept here rather than importing `alepha/websocket` so `alepha/server` stays
 * free of any dependency on the WebSocket module.
 */
export interface BunWebSocketUpgradeServer {
  upgrade(request: Request, options?: { data?: any }): boolean;
  requestIP?: (request: Request) => { address: string } | null;
}

/**
 * WebSocket handler registered on `alepha.store` under `"alepha.bun.websocket"`
 * before `BunHttpServerProvider` starts.
 *
 * `Bun.serve` requires its `websocket` callbacks at server creation time; a
 * provider that wants to accept upgrades on Bun stores this handler in its
 * `configure` hook so `BunHttpServerProvider.listen()` wires it directly into
 * `Bun.serve`.
 */
export interface BunWebSocketHandler {
  readonly maxPayloadLength?: number;
  upgrade(
    request: Request,
    server: BunWebSocketUpgradeServer,
  ): Promise<Response | boolean | undefined>;
  open(ws: any): void;
  message(ws: any, message: string | Uint8Array): void;
  close(ws: any, code: number, reason: string): void;
  pong?: (ws: any, data: Uint8Array) => void;
}

const envSchema = z.object({
  SERVER_PORT: z
    .integer()
    // `PORT` is what a host that allocates the port for you injects (Heroku,
    // Cloud Run, Railway, Fly), and it is read only when SERVER_PORT is unset.
    .meta({ min: 0, max: 65535, aliases: ["PORT"], secret: false })
    .describe("Set 0 to listen on a random port.")
    .default(3000),
  SERVER_HOST: z.text({
    default: "localhost",
    secret: false,
    description: "Set 0.0.0.0 to listen on all interfaces.",
  }),
});

declare module "alepha" {
  interface Env extends Partial<Infer<typeof envSchema>> {}
}

export class BunHttpServerProvider extends ServerProvider {
  protected readonly alepha = $inject(Alepha);
  protected readonly dateTimeProvider = $inject(DateTimeProvider);
  protected readonly log = $logger();
  protected readonly env = $env(envSchema);
  protected readonly router = $inject(ServerRouterProvider);

  protected bunServer?: ReturnType<typeof Bun.serve>;

  public get hostname(): string {
    const scheme = this.tls() ? "https" : "http";
    if (this.bunServer) {
      return `${scheme}://${this.bunServer.hostname}:${this.bunServer.port}`;
    }
    return `${scheme}://${this.env.SERVER_HOST}:${this.env.SERVER_PORT}`;
  }

  /**
   * The listener's TLS: a PEM certificate (with its chain) and its key, or
   * none for plain HTTP (the default). Override it to serve HTTPS, as an app
   * does on Node by giving `NodeHttpServerProvider` an `https.Server`.
   */
  protected tls(): { cert: string; key: string } | undefined {
    return undefined;
  }

  public readonly start = $hook({
    on: "start",
    // ⚠️ First, before every other start hook: `/livez` exists for the window
    // in which slow start hooks (migrations) run, and it answers only once
    // the listener is bound. The not-ready gate answers 503 to everything
    // else until the app is ready.
    priority: "first",
    handler: async () => {
      await this.listen();
    },
  });

  protected readonly stop = $hook({
    on: "stop",
    handler: async () => {
      if (this.alepha.isProduction()) {
        await this.close();
        return;
      }

      // do not await in development & test
      this.close().catch(() => {});
    },
  });

  protected async listen() {
    let port = this.env.SERVER_PORT;

    // for testing, use a random port if port is 3000 (default)
    if (this.alepha.isTest() && port === 3000) {
      port = 0;
    }

    const tls = this.tls();
    const wsHandler = this.alepha.store.get("alepha.bun.websocket");
    const fetchHandler = async (
      request: Request,
      server: BunWebSocketUpgradeServer,
    ): Promise<Response | undefined> => {
      this.log.trace(`Incoming Bun request -> ${request.url}`);

      if (
        wsHandler &&
        request.headers.get("upgrade")?.toLowerCase() === "websocket"
      ) {
        try {
          const upgraded = await wsHandler.upgrade(request, server);
          if (upgraded === true) {
            return undefined;
          }
          if (upgraded instanceof Response) {
            return upgraded;
          }
        } catch (err) {
          this.log.error("Error handling Bun WebSocket upgrade", err);
          return new Response("Internal Server Error", {
            status: 500,
            headers: { "content-type": "text/plain" },
          });
        }
      }

      // Create WebRequestEvent for handleWebRequest
      const webRequestEvent = {
        req: request,
        res: undefined as Response | undefined,
      };

      try {
        await this.handleWebRequest(webRequestEvent);

        if (!webRequestEvent.res) {
          // No response set, return 500
          return new Response("Internal Server Error", {
            status: 500,
            headers: { "content-type": "text/plain" },
          });
        }

        return webRequestEvent.res;
      } catch (err) {
        this.log.error("Error handling request", err);
        return new Response("Internal Server Error", {
          status: 500,
          headers: { "content-type": "text/plain" },
        });
      }
    };

    try {
      this.bunServer = wsHandler
        ? Bun.serve({
            port,
            hostname: this.env.SERVER_HOST,
            ...(tls ? { tls } : {}),
            fetch: fetchHandler,
            websocket: {
              maxPayloadLength: wsHandler.maxPayloadLength,
              idleTimeout: 0,
              sendPings: false,
              open: (ws) => wsHandler.open(ws),
              message: (ws, message) => wsHandler.message(ws, message),
              close: (ws, code, reason) => wsHandler.close(ws, code, reason),
              pong: (ws, data) => wsHandler.pong?.(ws, data),
            },
            error: (error: Error) => {
              this.log.error("Bun server error", error);
              return new Response("Internal Server Error", {
                status: 500,
                headers: { "content-type": "text/plain" },
              });
            },
          })
        : Bun.serve({
            port,
            hostname: this.env.SERVER_HOST,
            ...(tls ? { tls } : {}),
            fetch: async (
              request: Request,
              server: BunWebSocketUpgradeServer,
            ) =>
              (await fetchHandler(request, server)) ??
              new Response("Internal Server Error", {
                status: 500,
                headers: { "content-type": "text/plain" },
              }),
            error: (error: Error) => {
              this.log.error("Bun server error", error);
              return new Response("Internal Server Error", {
                status: 500,
                headers: { "content-type": "text/plain" },
              });
            },
          });

      this.log.info(`Server listening on ${this.hostname}/`);
    } catch (err) {
      this.log.error("Failed to start Bun server", err);
      throw err;
    }
  }

  protected async close() {
    if (!this.bunServer) {
      return;
    }

    try {
      // Bun's server.stop() returns a promise that resolves when all connections are closed
      const stopPromise = this.bunServer.stop();

      // Race between stop completion and timeout
      await Promise.race([this.dateTimeProvider.wait(10000), stopPromise]);

      this.bunServer = undefined;
      this.log.info("Server closed");
    } catch (err) {
      this.log.error("Error closing Bun server", err);
      throw err;
    }
  }
}
