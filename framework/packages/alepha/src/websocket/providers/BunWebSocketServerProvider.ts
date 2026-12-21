import type {
  BunWebSocketHandler,
  BunWebSocketUpgradeServer,
} from "alepha/server";

import {
  type LiveSocket,
  SocketWebSocketServerProvider,
} from "./SocketWebSocketServerProvider.ts";

// ---------------------------------------------------------------------------------------------------------------------

/**
 * Per-socket state attached to `Bun.ServerWebSocket.data` during upgrade.
 */
interface BunSocketData {
  path: string;
  url: string;
  userId?: string;
  roomId?: string;
  remoteAddress?: string;
  onMessage: Array<(text: string) => void>;
  onClose: Array<(code: number, reason: string) => void>;
  onError: Array<(error: unknown) => void>;
  onPong: Array<() => void>;
}

/**
 * Minimal Bun ServerWebSocket surface used by {@link BunWebSocketServerProvider}.
 */
interface BunServerWebSocket {
  readonly readyState: number;
  readonly data: BunSocketData;
  send(data: string): number;
  close(code?: number, reason?: string): void;
  ping(): number;
  terminate(): void;
}

// ---------------------------------------------------------------------------------------------------------------------

/**
 * Native Bun WebSocket server provider, wired directly into `Bun.serve` via
 * `BunHttpServerProvider`.
 *
 * Registers its upgrade and socket callbacks on `alepha.store` under
 * `"alepha.bun.websocket"` during `configure` - before `BunHttpServerProvider`'s
 * `priority: "first"` start hook creates the Bun server - so both `$websocket`
 * and `$room` endpoints run natively on `Bun.serve` with zero `ws` dependency.
 */
export class BunWebSocketServerProvider extends SocketWebSocketServerProvider {
  protected bunHandler?: BunWebSocketHandler;

  /**
   * Wrap a Bun `ServerWebSocket` into a {@link LiveSocket}.
   */
  protected wrapBunSocket(ws: BunServerWebSocket): LiveSocket {
    const data = ws.data;
    return {
      get readyState() {
        return ws.readyState;
      },
      send: (payload: string) => {
        ws.send(payload);
      },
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
        data.onMessage.push(listener);
      },
      onClose: (listener) => {
        data.onClose.push(listener);
      },
      onError: (listener) => {
        data.onError.push(listener);
      },
      onPong: (listener) => {
        data.onPong.push(listener);
      },
    };
  }

  /**
   * Extract the admission handshake from a Web `Request`.
   */
  protected handshakeOfRequest(
    request: Request,
    remoteAddress?: string,
  ): {
    url: string;
    headers: {
      authorization: string | undefined;
      cookie: string | undefined;
      origin: string | undefined;
      host: string | undefined;
      "sec-websocket-protocol": string | undefined;
    };
    ip?: string;
    signal: AbortSignal;
  } {
    const ip = remoteAddress?.replace(/^::ffff:/, "");
    return {
      url: request.url,
      headers: {
        authorization: request.headers.get("authorization") ?? undefined,
        cookie: request.headers.get("cookie") ?? undefined,
        origin: request.headers.get("origin") ?? undefined,
        host: request.headers.get("host") ?? undefined,
        "sec-websocket-protocol":
          request.headers.get("sec-websocket-protocol") ?? undefined,
      },
      ...(ip ? { ip } : {}),
      signal: request.signal,
    };
  }

  /**
   * Handle an incoming WebSocket upgrade request from `Bun.serve`'s `fetch`.
   *
   * Returns `true` when `server.upgrade()` succeeded, a `Response` when the
   * upgrade was refused (401/403/503), or `false` when the path does not belong
   * to any registered `$websocket` or `$room` endpoint (so `$proxy` or normal
   * HTTP routing can answer).
   */
  protected async handleBunUpgrade(
    request: Request,
    server: BunWebSocketUpgradeServer,
  ): Promise<Response | boolean> {
    const url = new URL(request.url, "http://localhost");
    const path = url.pathname;

    if (this.isProxiedUpgradePath(path)) {
      return false;
    }

    const endpoint = this.endpoints.get(path);
    const roomEndpoint = this.roomEndpoints.get(path);
    if (!endpoint && !roomEndpoint) {
      return false;
    }

    this.log.debug(`WebSocket upgrade request: ${path}`);

    const remoteAddress = server.requestIP?.(request)?.address;
    const handshake = this.handshakeOfRequest(request, remoteAddress);

    const admission = await this.admit(
      endpoint ?? roomEndpoint,
      handshake,
    ).catch((error: unknown) => {
      if (this.alepha.context.isAbortError(error, request.signal)) {
        this.log.debug(`WebSocket closed during admission on ${path}`);
      } else {
        this.log.error(`WebSocket admission failed on ${path}:`, error);
      }
      return undefined;
    });

    if (request.signal.aborted) {
      return new Response(null, { status: 499 });
    }
    if (!admission) {
      return new Response("Service Unavailable", { status: 503 });
    }
    if (!admission.accepted) {
      this.log.warn(`Rejected unauthorized WebSocket upgrade: ${path}`);
      return new Response(
        admission.status === 403 ? "Forbidden" : "Unauthorized",
        { status: admission.status === 403 ? 403 : 401 },
      );
    }

    const data: BunSocketData = {
      path,
      url: request.url,
      userId: admission.userId,
      roomId: admission.roomId,
      remoteAddress,
      onMessage: [],
      onClose: [],
      onError: [],
      onPong: [],
    };

    const protocol = this.protocol.answer(
      request.headers.get("sec-websocket-protocol") ?? undefined,
    );
    const upgraded = server.upgrade(request, {
      data,
      ...(protocol ? { headers: { "sec-websocket-protocol": protocol } } : {}),
    });
    if (!upgraded) {
      return new Response("WebSocket upgrade failed", { status: 400 });
    }

    return true;
  }

  protected handleBunOpen(ws: BunServerWebSocket): void {
    if (!this.running) {
      ws.close(1001, "Server shutting down");
      return;
    }
    const { path, url, userId, roomId, remoteAddress } = ws.data;
    const roomEndpoint = this.roomEndpoints.get(path);
    const endpoint = this.endpoints.get(path);
    if (!roomEndpoint && !endpoint) {
      ws.close(1011, "Unknown endpoint");
      return;
    }

    const liveSocket = this.wrapBunSocket(ws);
    const meta = { url, remoteAddress };

    if (roomEndpoint) {
      this.trackSocket(liveSocket);
      this.handleRoomSocket(liveSocket, roomEndpoint, meta, userId, roomId);
    } else if (endpoint) {
      this.trackSocket(liveSocket);
      this.handleChannelSocket(liveSocket, endpoint, meta, userId, roomId);
    }
  }

  protected handleBunMessage(
    ws: BunServerWebSocket,
    message: string | Uint8Array,
  ): void {
    const text =
      typeof message === "string"
        ? message
        : Buffer.from(message).toString("utf8");
    for (const listener of ws.data.onMessage) {
      listener(text);
    }
  }

  protected handleBunClose(
    ws: BunServerWebSocket,
    code: number,
    reason: string,
  ): void {
    for (const listener of ws.data.onClose) {
      listener(code, reason);
    }
  }

  protected handleBunPong(ws: BunServerWebSocket): void {
    for (const listener of ws.data.onPong) {
      listener();
    }
  }

  // -------------------------------------------------------------------------------------------------------------------

  protected override async onServerConfigure(): Promise<void> {
    if (this.alepha.isViteDev()) {
      return;
    }
    const getMaxPayload = () => this.wsOptions.maxPayload;
    this.bunHandler = {
      get maxPayloadLength() {
        return getMaxPayload();
      },
      upgrade: (request, server) => this.handleBunUpgrade(request, server),
      open: (ws) => this.handleBunOpen(ws as BunServerWebSocket),
      message: (ws, message) =>
        this.handleBunMessage(ws as BunServerWebSocket, message),
      close: (ws, code, reason) =>
        this.handleBunClose(ws as BunServerWebSocket, code, reason),
      pong: (ws) => this.handleBunPong(ws as BunServerWebSocket),
    };
    this.alepha.store.set("alepha.bun.websocket", this.bunHandler);
  }

  protected override async onServerStop(): Promise<void> {
    if (
      this.bunHandler &&
      this.alepha.store.get("alepha.bun.websocket") === this.bunHandler
    ) {
      this.alepha.store.set("alepha.bun.websocket", undefined);
    }
    this.bunHandler = undefined;
  }
}
