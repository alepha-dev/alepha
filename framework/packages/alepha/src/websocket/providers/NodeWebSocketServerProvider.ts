import type { IncomingMessage } from "node:http";

import { AbortedError } from "alepha";

import {
  type LiveSocket,
  SocketWebSocketConnection,
  SocketWebSocketServerProvider,
} from "./SocketWebSocketServerProvider.ts";

// ---------------------------------------------------------------------------------------------------------------------

export { SocketWebSocketConnection as NodeWebSocketConnection };

// ---------------------------------------------------------------------------------------------------------------------

export class NodeWebSocketServerProvider extends SocketWebSocketServerProvider {
  protected wss?: NodeWebSocketServer;

  /**
   * The HTTP server this provider attached its `upgrade` listener to, and the
   * listener itself — kept so `stop` can detach them. Required in Vite dev
   * mode, where the HTTP server OUTLIVES the Alepha instance: every dev
   * reload builds a fresh provider against the same long-lived Vite server,
   * so a listener that is never removed accumulates once per reload, each
   * stale one racing `wss.handleUpgrade` on a closed WebSocketServer.
   */
  protected attachedUpgradeServer?: {
    on(event: "upgrade", listener: (...args: any[]) => void): unknown;
    removeListener(
      event: "upgrade",
      listener: (...args: any[]) => void,
    ): unknown;
  };
  protected upgradeListener?: (
    request: IncomingMessage,
    socket: any,
    head: Buffer,
  ) => void;

  /**
   * The server to attach the WebSocket `upgrade` listener to. Standalone Node
   * runs own their server (`alepha.node.server`). Under `alepha dev`, Vite
   * owns the HTTP server and Alepha rides it — the same pattern the request
   * middleware uses — so fall back to the Vite dev server's `httpServer`
   * (stored as `alepha.vite.server` by ViteDevServerProvider.loadAlepha,
   * which runs before this ready hook).
   */
  protected resolveUpgradeServer():
    | NodeWebSocketServerProvider["attachedUpgradeServer"]
    | undefined {
    const own = this.alepha.store.get("alepha.node.server");
    if (own) return own;
    const vite = this.alepha.store.get("alepha.vite.server") as
      | {
          httpServer?:
            | NodeWebSocketServerProvider["attachedUpgradeServer"]
            | null;
        }
      | undefined;
    return vite?.httpServer ?? undefined;
  }

  /**
   * Wrap a Node `ws` socket as a {@link LiveSocket}.
   */
  protected wrapSocket(ws: NodeWebSocket): LiveSocket {
    return {
      get readyState() {
        return ws.readyState;
      },
      send: (data: string) =>
        new Promise<void>((resolve, reject) => {
          ws.send(data, (err) => {
            if (err) {
              reject(err);
            } else {
              resolve();
            }
          });
        }),
      close: (code?: number, reason?: string) => {
        ws.close(code, reason);
      },
      ping: () => {
        ws.ping();
      },
      terminate: () => {
        ws.terminate();
      },
      onMessage: (listener) => {
        ws.on("message", (data) => listener(this.decodeFrame(data)));
      },
      onClose: (listener) => {
        ws.on("close", (code, reason) => listener(code, reason.toString()));
      },
      onError: (listener) => {
        ws.on("error", listener);
      },
      onPong: (listener) => {
        ws.on("pong", listener);
      },
    };
  }

  protected async handleUpgrade(
    request: IncomingMessage,
    socket: any,
    head: Buffer,
  ): Promise<boolean> {
    const url = new URL(request.url || "/", "http://localhost");
    const path = url.pathname;

    // A `$proxy({ websocket: true })` owns its path family, a `$websocket`
    // under it included: its own `upgrade` listener answers, so leave the
    // socket alone.
    if (this.isProxiedUpgradePath(path)) {
      return false;
    }

    const endpoint = this.endpoints.get(path);
    const roomEndpoint = this.roomEndpoints.get(path);
    if (!endpoint && !roomEndpoint) {
      // Not our endpoint - in Vite dev mode, let Vite HMR handle it
      // In production, destroy the socket
      if (!this.alepha.isViteDev()) {
        this.log.warn(`No WebSocket endpoint found for path: ${path}`);
        socket.destroy();
      }
      return false;
    }

    this.log.debug(`WebSocket upgrade request: ${path}`);

    // One decision for all engines, see `WebSocketServerProvider.admit`: the
    // endpoint's own `authorize` hook when it has one, the session resolver
    // plus `secure` otherwise. A hook that throws is an outage, not a
    // revocation, so it answers 503 rather than the 401 a machine client
    // reads as "stop retrying".
    // Aborted when the socket closes before admission decided (#E85).
    const closed = new AbortController();
    const onClose = () =>
      closed.abort(new AbortedError("WebSocket closed during admission"));
    // `end` as well as `close`: an HTTP server socket is half-open, and once
    // upgraded nothing destroys it when the client's FIN arrives.
    socket.once("close", onClose);
    socket.once("end", onClose);
    // An upgrade socket is not flowing, and a socket that does not read
    // never sees the client's EOF, so a close would go unseen. Flowing while
    // admission runs loses nothing: a client sends no frame before the 101.
    // Paused again below, and resumed once `ws` holds the socket.
    socket.resume?.();
    const admission = await this.admit(endpoint ?? roomEndpoint, {
      ...this.handshakeOf(request),
      signal: closed.signal,
    })
      .catch((error: unknown) => {
        if (this.alepha.context.isAbortError(error, closed.signal)) {
          this.log.debug(`WebSocket closed during admission on ${path}`);
        } else {
          this.log.error(`WebSocket admission failed on ${path}:`, error);
        }
        return undefined;
      })
      .finally(() => {
        socket.off("close", onClose);
        socket.off("end", onClose);
        socket.pause?.();
      });
    if (closed.signal.aborted) {
      return false;
    }
    if (!admission) {
      socket.write("HTTP/1.1 503 Service Unavailable\r\n\r\n");
      socket.destroy();
      return false;
    }
    if (!admission.accepted) {
      this.log.warn(`Rejected unauthorized WebSocket upgrade: ${path}`);
      socket.write(
        admission.status === 403
          ? "HTTP/1.1 403 Forbidden\r\n\r\n"
          : "HTTP/1.1 401 Unauthorized\r\n\r\n",
      );
      socket.destroy();
      return false;
    }
    const { userId, roomId } = admission;

    this.wss?.handleUpgrade(request, socket, head, (ws) => {
      // Paused after admission, so nothing was read past ws; its listeners
      // are attached now. An explicit pause is not lifted by a new `data`
      // listener, so it is lifted here.
      socket.resume?.();
      const liveSocket = this.wrapSocket(ws);
      const meta = {
        url: request.url || "/",
        remoteAddress: request.socket.remoteAddress,
      };
      if (roomEndpoint) {
        this.trackSocket(liveSocket);
        this.handleRoomSocket(liveSocket, roomEndpoint, meta, userId, roomId);
      } else if (endpoint) {
        this.trackSocket(liveSocket);
        this.handleChannelSocket(liveSocket, endpoint, meta, userId, roomId);
      }
    });

    return true;
  }

  /**
   * The minimal shape of a Node upgrade request that admission reads: the
   * absolute URL, the headers a credential can arrive in, and the
   * `origin` and `host` the session cookie is checked against.
   */
  protected handshakeOf(request: IncomingMessage) {
    // `::ffff:203.0.113.10` is an IPv4 client on a dual-stack socket.
    const ip = request.socket?.remoteAddress?.replace(/^::ffff:/, "");
    return {
      url: `http://${request.headers.host ?? "localhost"}${request.url ?? "/"}`,
      headers: {
        authorization: request.headers.authorization,
        cookie: request.headers.cookie,
        // What `convertSessionCookie` checks before it reads the cookie: a
        // browser handshake always carries `Origin`, and without it here
        // every cookie upgrade was refused as cross-site.
        origin: request.headers.origin,
        host: request.headers.host,
        "sec-websocket-protocol": request.headers["sec-websocket-protocol"],
      },
      ...(ip ? { ip } : {}),
    };
  }

  /**
   * Decode a `ws` frame to text.
   *
   * With the default `binaryType` (`nodebuffer`) `ws` concatenates a
   * fragmented message into one Buffer; the array arm only comes with
   * `binaryType: "fragments"`, which nothing here sets, and is handled anyway
   * because a bare `.toString()` on that list would comma-join the chunks.
   */
  protected decodeFrame(data: NodeWebSocketData): string {
    if (Buffer.isBuffer(data)) {
      return data.toString();
    }
    if (Array.isArray(data)) {
      return Buffer.concat(data).toString();
    }
    return Buffer.from(data).toString();
  }

  // -------------------------------------------------------------------------------------------------------------------

  /**
   * `ws` is imported here, not at the top of the file: `alepha/websocket`
   * holds this provider on every runtime, and Bun serves WebSockets itself,
   * so an app running on Bun never reaches this line. `alepha dev` does, on
   * Bun too, since Vite serves on `node:http`.
   */
  protected override async onServerStart(): Promise<void> {
    const { WebSocketServer } = await import("ws");
    // `maxPayload` is the pre-parse transport backstop (see the atom's docblock in `websocketOptions.ts`): every
    // frame over this size is rejected by `ws` itself, before `handleRoomSocket`'s
    // `JSON.parse` or any app-level per-message cap ever sees it.
    this.wss = new WebSocketServer({
      noServer: true,
      maxPayload: this.wsOptions.maxPayload,
      // `ws` would answer the first offered protocol, whatever it holds.
      handleProtocols: (_offered, request) =>
        this.protocol.answer(request.headers["sec-websocket-protocol"]) ??
        false,
    });
  }

  protected override async onServerReady(): Promise<void> {
    if (!this.wss) {
      return;
    }

    // Attach upgrade handler to the HTTP server (must be done after HTTP server starts).
    // See resolveUpgradeServer for the Vite-dev fallback, and
    // attachedUpgradeServer for why the listener is kept for detachment.
    const httpServer = this.resolveUpgradeServer();
    if (httpServer) {
      this.upgradeListener = (request, socket, head) => {
        this.handleUpgrade(request, socket, head).catch((error) => {
          this.log.error("Unhandled error during WebSocket upgrade:", error);
          socket.destroy();
        });
      };
      this.attachedUpgradeServer = httpServer;
      httpServer.on("upgrade", this.upgradeListener);
      this.log.debug("WebSocket upgrade handler attached to HTTP server");
    } else {
      this.log.warn(
        "No HTTP server found - WebSocket upgrade handler not attached",
      );
    }
  }

  protected override async onServerStop(): Promise<void> {
    // Detach the upgrade listener: in Vite dev the HTTP server outlives this
    // provider (see attachedUpgradeServer), so leaving it would leak one
    // dead handler per dev reload.
    if (this.attachedUpgradeServer && this.upgradeListener) {
      this.attachedUpgradeServer.removeListener(
        "upgrade",
        this.upgradeListener,
      );
      this.attachedUpgradeServer = undefined;
      this.upgradeListener = undefined;
    }

    if (this.wss) {
      const wss = this.wss;
      this.wss = undefined;
      await new Promise<void>((resolve, reject) => {
        wss.close((err) => {
          if (err) {
            reject(err);
          } else {
            resolve();
          }
        });
      });
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------------

/**
 * The part of a `ws` socket this provider calls.
 *
 * `ws` ships inside `alepha`, so a published declaration cannot name its
 * `WebSocket`, which satisfies this. The same goes for the server below.
 */
export interface NodeWebSocket {
  readonly readyState: number;
  send(data: string, callback: (error?: Error | null) => void): void;
  close(code?: number, reason?: string): void;
  ping(): void;
  terminate(): void;
  on(event: "message", listener: (data: NodeWebSocketData) => void): unknown;
  on(event: "close", listener: (code: number, reason: Buffer) => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
  on(event: "pong", listener: () => void): unknown;
}

export interface NodeWebSocketServer {
  handleUpgrade(
    request: IncomingMessage,
    socket: any,
    head: Buffer,
    callback: (ws: NodeWebSocket) => void,
  ): void;
  close(callback?: (error?: Error) => void): void;
}

export type NodeWebSocketData = Buffer | ArrayBuffer | Buffer[];
