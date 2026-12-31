import {
  $env,
  $hook,
  $inject,
  AbortedError,
  Alepha,
  BunFileStreams,
} from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";

import {
  chmodUnixSocket,
  parseUnixSocketMode,
  prepareUnixSocket,
  unlinkUnixSocket,
} from "../helpers/unixSocket.ts";
import type { WebRequestEvent } from "../interfaces/ServerRequest.ts";
import { httpServerEnvSchema } from "../schemas/httpServerEnvSchema.ts";
import { ServerProvider } from "./ServerProvider.ts";
import { ServerRouterProvider } from "./ServerRouterProvider.ts";

/**
 * Minimal Bun server surface a WebSocket handler uses during an upgrade.
 *
 * Kept here rather than importing `alepha/websocket` so `alepha/server` stays
 * free of any dependency on the WebSocket module.
 */
export interface BunWebSocketUpgradeServer {
  upgrade(
    request: Request,
    options: { data?: any; headers?: Record<string, string> },
  ): boolean;
  requestIP?: (request: Request) => { address: string } | null;
}

/**
 * The part of Bun's server that sets the idle timeout of one connection.
 */
export interface BunIdleTimeoutServer {
  timeout(request: Request, seconds: number): void;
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

export class BunHttpServerProvider extends ServerProvider {
  /**
   * The longest idle timeout Bun takes, in seconds.
   */
  protected static readonly MAX_IDLE_TIMEOUT = 255;

  protected readonly alepha = $inject(Alepha);
  protected readonly dateTimeProvider = $inject(DateTimeProvider);
  protected readonly log = $logger();
  protected readonly env = $env(httpServerEnvSchema);
  protected readonly router = $inject(ServerRouterProvider);

  /**
   * Seconds a connection may stay silent between two requests before it is
   * closed (0 to 255, 0 for never). A request being worked on has no limit:
   * Bun would otherwise cut a slow answer, a silent stream or a paused
   * upload. One exception: a file from disk sent with its length, which gets
   * {@link MAX_IDLE_TIMEOUT}, so a download paused longer than that is cut.
   * A client that stalls halfway through its body is held too, where
   * Node ends it after five minutes: bound that in the proxy in front.
   */
  protected readonly idleTimeout: number = 120;

  protected bunServer?: ReturnType<typeof Bun.serve>;
  protected boundUnixPath?: string;

  public override get unix(): string | undefined {
    return this.env.SERVER_UNIX || undefined;
  }

  public get hostname(): string {
    if (this.unix) {
      return `unix://${this.unix}`;
    }

    const scheme = this.tls() ? "https" : "http";
    if (this.bunServer) {
      return this.toOrigin(
        scheme,
        this.bunServer.hostname ?? this.env.SERVER_HOST,
        this.bunServer.port,
      );
    }
    return this.toOrigin(scheme, this.env.SERVER_HOST, this.env.SERVER_PORT);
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
      if (this.alepha.isProduction() || this.boundUnixPath) {
        await this.close();
        return;
      }

      // do not await in development & test
      this.close().catch(() => {});
    },
  });

  /**
   * As on Node (`createNodeRequestSignal`), the reason is an `AbortedError`:
   * Bun gives its own signal a `DOMException` (#Q6734).
   */
  protected override createWebRequestSignal(req: Request): AbortSignal {
    const controller = new AbortController();
    const abort = () =>
      controller.abort(new AbortedError("Client disconnected"));
    if (req.signal.aborted) {
      abort();
    } else {
      req.signal.addEventListener("abort", abort, { once: true });
    }
    return controller.signal;
  }

  /**
   * Run a request with no idle timeout on its connection, and set it back
   * once the request is answered, so an idle keep-alive connection still
   * ends. A streamed answer is over only when its stream is.
   */
  protected async withoutIdleTimeout(
    request: Request,
    server: BunIdleTimeoutServer,
    handler: (event: WebRequestEvent) => Promise<Response | undefined>,
  ): Promise<Response | undefined> {
    const event: WebRequestEvent = { req: request };
    server.timeout(request, 0);
    const response = await handler(event);
    // Upgraded to a WebSocket, which has an idle timeout of its own.
    if (!response) {
      return response;
    }

    const restore = () => server.timeout(request, this.idleTimeout);
    if (!event.streamed || !response.body) {
      restore();
      return response;
    }

    // A file from disk with its length: wrapped, it would lose the
    // `content-length` (#Q6733). Its end cannot be seen then, so the
    // connection gets the longest timeout there is: enough for a download
    // paused for four minutes, and an idle connection still ends. Set on the
    // next turn: Bun puts the server's own timeout back as it starts to send
    // a file's stream, over whatever was set before.
    if (
      BunFileStreams.has(response.body) &&
      response.headers.has("content-length")
    ) {
      const longest =
        this.idleTimeout === 0 ? 0 : BunHttpServerProvider.MAX_IDLE_TIMEOUT;
      setTimeout(() => server.timeout(request, longest), 0);
      return response;
    }

    const reader = response.body.getReader();
    // As on Node (`handleNodeRequest`): the first read gets until the next
    // `setImmediate` to fail, while there is still a status to choose. Once
    // the stream is handed to Bun, a failure resets the connection, and its
    // `error()` handler is never called. A source that is merely slow holds
    // the head back by that one turn.
    let first: ReturnType<typeof reader.read> | undefined = reader.read();
    const failure = await Promise.race([
      first.then(
        () => undefined,
        (error: unknown) => ({ error }),
      ),
      new Promise<undefined>((resolve) =>
        setImmediate(() => resolve(undefined)),
      ),
    ]);
    if (failure) {
      this.log.error(
        "Response stream failed before its first chunk",
        failure.error,
      );
      reader.releaseLock();
      restore();
      return new Response(this.internalServerErrorMessage, {
        status: 500,
        headers: { "content-type": "text/plain" },
      });
    }

    const body = new ReadableStream<Uint8Array>(
      {
        pull: async (controller) => {
          const read = first ?? reader.read();
          first = undefined;
          const { done, value } = await read;
          if (done) {
            restore();
            controller.close();
          } else {
            controller.enqueue(value);
          }
        },
        cancel: (reason) => reader.cancel(reason),
      },
      { highWaterMark: 0 },
    );
    return new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  }

  protected async listen() {
    const unixPath = this.unix;
    const unixMode = unixPath
      ? parseUnixSocketMode(this.env.SERVER_UNIX_MODE)
      : undefined;

    if (unixPath) {
      await prepareUnixSocket(unixPath);
    }

    let port = this.env.SERVER_PORT;

    // for testing, use a random port if port is 3000 (default)
    if (!unixPath && this.alepha.isTest() && port === 3000) {
      port = 0;
    }

    const tls = this.tls();
    const wsHandler = this.alepha.store.get("alepha.bun.websocket");
    const handleRequest = async (
      webRequestEvent: WebRequestEvent,
      server: BunWebSocketUpgradeServer,
    ): Promise<Response | undefined> => {
      const request = webRequestEvent.req;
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

      // Read now: Bun forgets it once the request is answered.
      webRequestEvent.ip = server.requestIP?.(request)?.address;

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

    const fetchHandler = (
      request: Request,
      server: BunWebSocketUpgradeServer & BunIdleTimeoutServer,
    ): Promise<Response | undefined> =>
      this.withoutIdleTimeout(request, server, (event) =>
        handleRequest(event, server),
      );

    const listenTarget = unixPath
      ? { unix: unixPath }
      : { port, hostname: this.env.SERVER_HOST };

    try {
      this.bunServer = wsHandler
        ? Bun.serve({
            ...listenTarget,
            idleTimeout: this.idleTimeout,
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
            ...listenTarget,
            idleTimeout: this.idleTimeout,
            ...(tls ? { tls } : {}),
            fetch: async (
              request: Request,
              server: BunWebSocketUpgradeServer & BunIdleTimeoutServer,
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

      this.alepha.store.set("alepha.bun.server", this.bunServer);

      if (unixPath) {
        this.boundUnixPath = unixPath;
        await chmodUnixSocket(unixPath, unixMode!);
        this.alepha.store.set("alepha.server.unix" as any, unixPath);
        this.log.info(`Server listening on ${this.hostname}`);
      } else {
        this.log.info(`Server listening on ${this.hostname}/`);
      }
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
      // Close idle keep-alive connections immediately outside production so
      // awaiting close() (for example on Unix sockets) never blocks on timeout.
      const stopPromise = this.bunServer.stop(!this.alepha.isProduction());

      // Race between stop completion and timeout
      await Promise.race([this.dateTimeProvider.wait(10000), stopPromise]);

      this.bunServer = undefined;
      this.alepha.store.set("alepha.bun.server", undefined);

      const unixPath = this.boundUnixPath;
      this.boundUnixPath = undefined;
      if (unixPath) {
        await unlinkUnixSocket(unixPath);
        if (this.alepha.store.get("alepha.server.unix" as any) === unixPath) {
          this.alepha.store.set("alepha.server.unix" as any, undefined);
        }
      }

      this.log.info("Server closed");
    } catch (err) {
      this.log.error("Error closing Bun server", err);
      throw err;
    }
  }
}
