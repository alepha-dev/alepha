import {
  $hook,
  $inject,
  $store,
  AlephaError,
  RuntimeRulesProvider,
  SchemaValidator,
  type ZodString,
} from "alepha";
import { CryptoProvider } from "alepha/crypto";
import { $logger } from "alepha/logger";

import { WebSocketValidationError } from "../errors/WebSocketError.ts";
import type {
  RoomClock,
  RoomPrimitiveOptions,
  RoomSocket,
} from "../interfaces/RoomInterfaces.ts";
import type {
  EmitOptions,
  WebSocketConnection,
  WebSocketHandlerContext,
  WebSocketPrimitiveOptions,
  WebSocketState,
} from "../interfaces/WebSocketInterfaces.ts";
import type { TWSObject } from "../primitives/$channel.ts";
import { RoomManager } from "../services/RoomManager.ts";
import { WebSocketChannelConnection } from "../services/WebSocketClient.ts";
import { WebSocketTopicService } from "../services/WebSocketTopicService.ts";
import { websocketOptions } from "../websocketOptions.ts";
import { RoomEngine } from "./RoomEngine.ts";
import { WebSocketServerProvider } from "./WebSocketServerProvider.ts";

// ---------------------------------------------------------------------------------------------------------------------

/**
 * Minimal per-connection socket contract shared by in-process WebSocket
 * transports (Node's `ws` and Bun's `Bun.serve` WebSocket).
 */
export interface LiveSocket {
  readonly readyState: number;
  send(data: string): void | Promise<void>;
  close(code?: number, reason?: string): void;
  ping(): void;
  terminate(): void;
  onMessage(listener: (text: string) => void): void;
  onClose(listener: (code: number, reason: string) => void): void;
  onError(listener: (error: unknown) => void): void;
  onPong(listener: () => void): void;
}

export interface LiveSocketMetadata {
  url: string;
  remoteAddress?: string;
}

// ---------------------------------------------------------------------------------------------------------------------

/**
 * Shared in-process WebSocket server implementation for long-lived runtimes
 * (Node and Bun).
 *
 * Owns endpoint and room registries, per-user connection limits, room engines,
 * topic fan-out, heartbeat ping/pong, observability hooks, and graceful
 * shutdown. Subclasses supply only the HTTP upgrade and transport socket
 * wiring.
 */
export abstract class SocketWebSocketServerProvider extends WebSocketServerProvider {
  protected readonly roomManager = $inject(RoomManager);
  protected readonly topicService = $inject(WebSocketTopicService);
  protected readonly schemaValidator = $inject(SchemaValidator);
  protected readonly runtimeRules = $inject(RuntimeRulesProvider);
  protected readonly crypto = $inject(CryptoProvider);
  protected readonly log = $logger();
  protected readonly wsOptions = $store(websocketOptions);

  protected endpoints = new Map<string, WebSocketPrimitiveOptions<any, any>>();
  protected connections = new Map<string, WebSocketConnection>();
  protected userConnections = new Map<string, Set<string>>(); // userId → Set<connectionId>

  /**
   * Numeric WebSocket.OPEN state (RFC 6455 / WHATWG WebSocket), matching both
   * `ws` and Bun's `ServerWebSocket`.
   */
  public static readonly SOCKET_OPEN = 1;

  /**
   * Connection ids must be unique across ALL instances: `emit()` distributes
   * connectionIds/exceptConnectionIds over the topic bus and every instance
   * matches them against its local connections. A per-process counter makes
   * instance B's `ws-1` answer to messages addressed to instance A's `ws-1`
   * (and `exceptSelf` exclude the wrong sockets everywhere). The Cloudflare
   * path already uses randomUUID.
   */
  protected createConnectionId(): string {
    return `ws-${this.crypto.randomUUID()}`;
  }

  /**
   * Registered `$room` endpoints, keyed by channel path.
   */
  protected roomEndpoints = new Map<
    string,
    RoomPrimitiveOptions<any, any, any>
  >();

  /**
   * Live room engines, keyed by `channelPath:roomId`.
   */
  protected roomEngines = new Map<string, RoomEngine<any, any, any>>();

  /**
   * Last time each engine was touched, for idle eviction.
   */
  protected roomEngineTouched = new Map<string, number>();

  /**
   * How long a socket-less room engine may sit idle before it is disposed.
   *
   * Engines are only removed on the socket-close path, so a HEADLESS room —
   * one reached solely through `call()` — was never collected: every distinct
   * roomId ever called accumulated for the life of the process, which for an
   * id-per-user pattern is unbounded. Sweeping only touches engines with no
   * sockets, so a live room is never disturbed.
   */
  protected static readonly ROOM_IDLE_TTL_MS = 5 * 60_000;
  protected roomSweeper?: ReturnType<typeof setInterval>;

  /**
   * Ping interval. A socket that has not answered a ping by the NEXT tick is
   * terminated.
   *
   * Without this, a half-open TCP connection lingered forever: it kept
   * counting against `maxConnectionsPerUser` (locking the user out of their
   * own account) and held room tick loops alive for a client that was gone.
   */
  protected static readonly HEARTBEAT_MS = 30_000;

  /**
   * Sockets that have not answered the last ping.
   */
  protected readonly awaitingPong = new WeakSet<LiveSocket>();

  /**
   * Every live socket, for the liveness sweep.
   */
  protected readonly sockets = new Set<LiveSocket>();

  /**
   * Whether the server runtime has been started (and not yet stopped).
   */
  protected running = false;

  /**
   * Ping every socket; terminate the ones that ignored the previous ping.
   */
  protected pingConnections(): void {
    for (const ws of this.sockets) {
      if (this.awaitingPong.has(ws)) {
        this.log.debug("Terminating unresponsive WebSocket");
        this.sockets.delete(ws);
        this.awaitingPong.delete(ws);
        ws.terminate();
        continue;
      }
      this.awaitingPong.add(ws);
      try {
        ws.ping();
      } catch {
        this.sockets.delete(ws);
      }
    }
  }

  /**
   * Track a socket for the liveness sweep.
   */
  protected trackSocket(ws: LiveSocket): void {
    this.sockets.add(ws);
    ws.onPong(() => this.awaitingPong.delete(ws));
    ws.onClose(() => {
      this.sockets.delete(ws);
      this.awaitingPong.delete(ws);
    });
  }

  /**
   * Real timers for the room tick loop.
   */
  protected readonly roomClock: RoomClock = {
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval: (handle) =>
      clearInterval(handle as ReturnType<typeof setInterval>),
    // alepha-allow no-date-now: `now` is already an injectable seam, overridden wherever the clock needs to be controlled
    now: () => Date.now(),
  };

  // -------------------------------------------------------------------------------------------------------------------

  public registerEndpoint<TClient extends TWSObject, TServer extends TWSObject>(
    config: WebSocketPrimitiveOptions<TClient, TServer>,
  ): void {
    const path = config.channel.options.path;
    this.assertAdmissionOptions(config, path);
    this.runtimeRules.assertOverrides(`websocket ${path}`, config.rules);
    this.endpoints.set(path, config);
  }

  /**
   * Look up a registered endpoint by its channel path.
   */
  public getEndpoint(
    channelPath: string,
  ): WebSocketPrimitiveOptions<any, any> | undefined {
    return this.endpoints.get(channelPath);
  }

  public async emit<TClient extends TWSObject>(
    channelPath: string,
    options: EmitOptions<TClient>,
  ): Promise<void> {
    // Publish to topic so all server instances receive it
    await this.topicService.publish({
      channelPath,
      roomIds: options.roomIds
        ? options.roomIds
        : options.roomId
          ? [options.roomId]
          : undefined,
      userIds: options.userIds
        ? options.userIds
        : options.userId
          ? [options.userId]
          : undefined,
      connectionIds: options.connectionIds
        ? options.connectionIds
        : options.connectionId
          ? [options.connectionId]
          : undefined,
      exceptConnectionIds: options.exceptConnectionIds,
      exceptUserIds: options.exceptUserIds,
      message: options.message,
    });
  }

  public getConnections(): WebSocketConnection[] {
    return Array.from(this.connections.values());
  }

  public getRoomConnections(roomId: string): WebSocketConnection[] {
    const connectionIds = this.roomManager.getRoomConnections(roomId);
    return connectionIds
      .map((id) => this.connections.get(id))
      .filter((conn): conn is WebSocketConnection => conn !== undefined);
  }

  public getUserConnections(userId: string): WebSocketConnection[] {
    const connectionIds = this.userConnections.get(userId);
    if (!connectionIds) {
      return [];
    }
    return Array.from(connectionIds)
      .map((id) => this.connections.get(id))
      .filter((conn): conn is WebSocketConnection => conn !== undefined);
  }

  public async closeConnection(
    connectionId: string,
    code?: number,
    reason?: string,
  ): Promise<void> {
    const connection = this.connections.get(connectionId);
    if (!connection) {
      this.log.warn(`Connection not found: ${connectionId}`);
      return;
    }
    await connection.close(code, reason);
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Stateful rooms ($room)
  // -------------------------------------------------------------------------------------------------------------------

  public registerRoom(options: RoomPrimitiveOptions<any, any, any>): void {
    this.assertAdmissionOptions(options, options.channel.options.path);
    this.roomEndpoints.set(options.channel.options.path, options);
  }

  public getRoomEndpoint(
    channelPath: string,
  ): RoomPrimitiveOptions<any, any, any> | undefined {
    return this.roomEndpoints.get(channelPath);
  }

  public async callRoom(
    channelPath: string,
    roomId: string,
    method: string,
    args: unknown[] = [],
  ): Promise<unknown> {
    this.roomEngineTouched.set(
      `${channelPath}:${roomId}`,
      this.roomClock.now(),
    );
    return this.getRoomEngine(channelPath, roomId).call(method, args);
  }

  /**
   * Dispose socket-less room engines that have been idle past the TTL.
   */
  protected sweepIdleRooms(): void {
    const now = this.roomClock.now();
    for (const [key, engine] of this.roomEngines) {
      if (engine.size > 0) {
        continue;
      }
      const touched = this.roomEngineTouched.get(key) ?? 0;
      if (now - touched < SocketWebSocketServerProvider.ROOM_IDLE_TTL_MS) {
        continue;
      }
      this.log.debug(`Evicting idle room engine '${key}'`);
      engine.dispose();
      this.roomEngines.delete(key);
      this.roomEngineTouched.delete(key);
    }
  }

  public async broadcastToRoom(
    channelPath: string,
    roomId: string,
    message: unknown,
    options?: { exceptConnectionIds?: string[] },
  ): Promise<void> {
    this.roomEngines
      .get(`${channelPath}:${roomId}`)
      ?.broadcast(message, options);
  }

  /**
   * Get or create the room engine for one `channelPath:roomId`. The engine
   * validates client frames against the channel `out` schema and drives its
   * tick loop off the process clock.
   */
  protected getRoomEngine(
    channelPath: string,
    roomId: string,
  ): RoomEngine<any, any, any> {
    const key = `${channelPath}:${roomId}`;
    const existing = this.roomEngines.get(key);
    if (existing) return existing;

    const endpoint = this.roomEndpoints.get(channelPath);
    if (!endpoint) {
      throw new AlephaError(`No room endpoint registered for ${channelPath}`);
    }
    const outSchema = endpoint.channel.options.schema.out;
    const engine = new RoomEngine({
      roomId,
      clock: this.roomClock,
      options: endpoint,
      validate: (message) => this.schemaValidator.validate(outSchema, message),
      log: (level, message, data) => this.log[level](message, data),
    });
    this.roomEngines.set(key, engine);
    return engine;
  }

  // -------------------------------------------------------------------------------------------------------------------

  /**
   * Whether `path` belongs to a `$proxy({ websocket: true })` prefix. Read by
   * name so this module never imports `alepha/server/proxy`.
   */
  protected isProxiedUpgradePath(path: string): boolean {
    const proxied =
      (this.alepha.store.get("alepha.server.proxy.upgradePaths" as never) as
        | string[]
        | undefined) ?? [];
    return proxied.some(
      (prefix) => path.startsWith(prefix) || `${path}/` === prefix,
    );
  }

  /**
   * Hold every room id the client named to the channel's `schema.roomId`,
   * closing the socket with 1008 on the first one that fails.
   *
   * `safeParse` rather than the codec: a `ZodString` is all this option can
   * be, and there is no decoded value to keep - only a yes or a no.
   *
   * The literal `default` is skipped: `extractRoomIds` substitutes it for a
   * client that named no room, so it is the framework's own fallback rather
   * than something a client chose, and a channel declaring `z.uuid()` would
   * otherwise refuse every connection that simply omitted the parameter.
   * The Cloudflare room applies the same rule.
   */
  protected roomIdsAccepted(
    endpoint: {
      channel: { options: { schema: { roomId?: ZodString } } };
    },
    roomIds: string[],
    ws: Pick<LiveSocket, "close">,
  ): boolean {
    const schema = endpoint.channel.options.schema.roomId;
    if (!schema) return true;

    for (const roomId of roomIds) {
      if (roomId === "default") continue;
      if (!schema.safeParse(roomId).success) {
        this.log.warn(`Rejected room id '${roomId}'`);
        ws.close(1008, "Invalid room id");
        return false;
      }
    }
    return true;
  }

  /**
   * How many sockets `userId` holds on the endpoint at `channelPath`: what
   * `maxConnectionsPerUser` caps. `userConnections` spans every endpoint, so
   * counting it whole refused a user's first socket on one endpoint for the
   * sockets they held on another.
   */
  protected userConnectionCount(userId: string, channelPath: string): number {
    let count = 0;
    for (const id of this.userConnections.get(userId) ?? []) {
      if (this.connections.get(id)?.channelPath === channelPath) {
        count++;
      }
    }
    return count;
  }

  /**
   * Warn (dev only) when a single connection is placed in more than one room.
   * On the Cloudflare provider a socket lives in exactly one Durable Object, so
   * multi-room connections are not portable.
   */
  protected warnMultiRoom(roomIds: string[]): void {
    if (roomIds.length > 1 && !this.alepha.isProduction()) {
      this.log.warn(
        `WebSocket connection joined multiple rooms (${roomIds.join(", ")}); ` +
          "this is not portable to the Cloudflare provider (one room per connection).",
      );
    }
  }

  /**
   * Adapt one live socket into a {@link RoomSocket} and drive its room
   * engine's join/message/leave lifecycle. The room's tick loop, state and
   * per-recipient send all live in the engine.
   */
  protected handleRoomSocket(
    ws: LiveSocket,
    endpoint: RoomPrimitiveOptions<any, any, any>,
    meta: LiveSocketMetadata,
    userId: string | undefined,
    admittedRoomId?: string,
  ): void {
    const path = endpoint.channel.options.path;
    const connectionId = this.createConnectionId();
    const url = new URL(meta.url || "/", "http://localhost");
    // The room the credential named wins over the one the URL asked for.
    const roomIds = admittedRoomId
      ? [admittedRoomId]
      : this.extractRoomIds(url);
    const roomId = roomIds[0] ?? "default";

    if (!this.roomIdsAccepted(endpoint, roomIds, ws)) {
      return;
    }

    if (userId && endpoint.maxConnectionsPerUser) {
      if (
        this.userConnectionCount(userId, path) >= endpoint.maxConnectionsPerUser
      ) {
        this.log.warn(
          `User ${userId} exceeded max connections (${endpoint.maxConnectionsPerUser})`,
        );
        ws.close(1008, "Max connections per user exceeded");
        return;
      }
    }

    const engine = this.getRoomEngine(path, roomId);
    const key = `${path}:${roomId}`;
    const roomSocket: RoomSocket = {
      id: connectionId,
      userId,
      query: Object.fromEntries(url.searchParams),
      data: {},
      sendRaw: (data) => {
        if (ws.readyState === SocketWebSocketServerProvider.SOCKET_OPEN) {
          void ws.send(data);
        }
      },
      close: (code, reason) => ws.close(code, reason),
    };

    if (userId) {
      let userConns = this.userConnections.get(userId);
      if (!userConns) {
        userConns = new Set();
        this.userConnections.set(userId, userConns);
      }
      userConns.add(connectionId);
    }

    // Room sockets belong in the same registry as channel sockets. Without
    // this, `getConnections()` / `getUserConnections()` / `closeConnection()`
    // could not see them, and the stop hook's close-all loop skipped them —
    // so shutdown tore rooms down abruptly (1006) instead of sending a 1001.
    this.connections.set(connectionId, {
      id: connectionId,
      userId,
      channelPath: path,
      roomIds: [roomId],
      send: async (message: unknown) => {
        if (ws.readyState === SocketWebSocketServerProvider.SOCKET_OPEN) {
          await ws.send(
            typeof message === "string" ? message : JSON.stringify(message),
          );
        }
      },
      close: async (code?: number, reason?: string) => {
        ws.close(code, reason);
      },
      get readyState() {
        return ws.readyState as unknown as WebSocketState;
      },
    });

    this.log.info(`WebSocket room connection established: ${connectionId}`, {
      path,
      roomId,
      userId,
      remoteAddress: meta.remoteAddress,
    });

    // `join` is async (the room's `state` factory may be), so frames and the
    // close event can arrive before the socket is actually admitted. Gate both
    // on the join promise: without it, a close during an async factory
    // early-returns from `leave()` (socket not in the engine yet) and the
    // later-resolving join admits a ghost that keeps the room non-empty
    // forever — tick loop spinning, `onEmpty` never persisting.
    let closed = false;
    const joined = engine.join(roomSocket).then(
      () => true,
      (error) => {
        this.log.error(`Failed to join room on ${connectionId}:`, error);
        ws.close(1011, "Room join failed");
        return false;
      },
    );

    ws.onMessage((text) => {
      let parsed: any;
      try {
        parsed = JSON.parse(text);
      } catch {
        this.log.warn(`Received non-JSON room message on ${connectionId}`);
        return;
      }
      const message = parsed?.message ?? parsed;
      joined
        .then((ok) => {
          if (!ok || closed) return;
          return engine.message(connectionId, message);
        })
        .catch((error) => {
          this.log.error(
            `Error handling room message on ${connectionId}:`,
            error,
          );
        });
    });

    ws.onClose((code, reason) => {
      closed = true;
      this.log.info(`WebSocket room connection closed: ${connectionId}`, {
        code,
        reason,
      });
      this.connections.delete(connectionId);
      if (userId) {
        const userConns = this.userConnections.get(userId);
        if (userConns) {
          userConns.delete(connectionId);
          if (userConns.size === 0) this.userConnections.delete(userId);
        }
      }
      // Wait for the pending join before leaving, so a disconnect that races
      // an async factory still removes the socket.
      joined
        .then(() => engine.leave(connectionId))
        .then(() => {
          // Only this engine, and only once no join is on its way in: a
          // socket joining during the teardown would otherwise sit in an
          // engine no broadcast reaches, beside a second one for its room.
          if (engine.idle && this.roomEngines.get(key) === engine) {
            this.roomEngines.delete(key);
          }
        })
        .catch((error) => {
          this.log.error(`Error leaving room on ${connectionId}:`, error);
        });
    });

    ws.onError((error) => {
      this.log.error(`WebSocket room error on ${connectionId}:`, error);
    });
  }

  protected handleChannelSocket<
    TClient extends TWSObject,
    TServer extends TWSObject,
  >(
    ws: LiveSocket,
    endpoint: WebSocketPrimitiveOptions<TClient, TServer>,
    meta: LiveSocketMetadata,
    userId: string | undefined,
    admittedRoomId?: string,
  ): void {
    const connectionId = this.createConnectionId();

    // Extract roomIds from query params (e.g., ?roomId=room1&roomId=room2 or ?roomIds=room1,room2),
    // unless `authorize` named the room, in which case the URL's are ignored.
    const url = new URL(meta.url || "/", "http://localhost");
    const roomIds = admittedRoomId
      ? [admittedRoomId]
      : this.extractRoomIds(url);
    this.warnMultiRoom(roomIds);

    if (!this.roomIdsAccepted(endpoint, roomIds, ws)) {
      return;
    }

    // Check max connections per user before registering
    if (userId && endpoint.maxConnectionsPerUser) {
      if (
        this.userConnectionCount(userId, endpoint.channel.options.path) >=
        endpoint.maxConnectionsPerUser
      ) {
        this.log.warn(
          `User ${userId} exceeded max connections (${endpoint.maxConnectionsPerUser})`,
        );
        ws.close(1008, "Max connections per user exceeded");
        return;
      }
    }

    const connection = this.alepha.inject(SocketWebSocketConnection, {
      lifetime: "transient",
      args: [connectionId, userId, roomIds, ws, this, endpoint],
    });

    this.connections.set(connectionId, connection);

    // Track user connections
    if (userId) {
      let userConns = this.userConnections.get(userId);
      if (!userConns) {
        userConns = new Set();
        this.userConnections.set(userId, userConns);
      }
      userConns.add(connectionId);
    }

    // Join rooms
    if (roomIds.length > 0) {
      this.roomManager.joinRooms(connectionId, roomIds);
    }

    this.log.info(`WebSocket connection established: ${connectionId}`, {
      path: endpoint.channel.options.path,
      userId,
      roomIds,
      remoteAddress: meta.remoteAddress,
    });

    const path = endpoint.channel.options.path;
    this.emitHook("websocket:connected", { connectionId, path });

    // Call onConnect handler if provided
    if (endpoint.onConnect) {
      Promise.resolve(
        endpoint.onConnect({ connectionId, userId, roomIds }),
      ).catch((error) => {
        this.log.error("Error in onConnect handler:", error);
      });
    }

    ws.onMessage((text) => {
      this.emitHook("websocket:message:received", {
        connectionId,
        path,
        message: text,
      });
      // Each message is a unit of work the runtime rules judge on its own,
      // like a request: a query in a loop in a handler is an N+1 there too.
      this.runtimeRules
        .runUnit(
          { kind: "message", route: path, overrides: endpoint.rules },
          () => connection.handleMessage(text),
        )
        .catch((error) => {
          this.log.error(
            `Unhandled error in message handler for ${connectionId}:`,
            error,
          );
        });
    });

    ws.onClose((code, reason) => {
      this.log.info(`WebSocket connection closed: ${connectionId}`, {
        code,
        reason,
      });

      // Clean up
      this.connections.delete(connectionId);
      this.roomManager.leaveAllRooms(connectionId);

      if (userId) {
        const userConns = this.userConnections.get(userId);
        if (userConns) {
          userConns.delete(connectionId);
          if (userConns.size === 0) {
            this.userConnections.delete(userId);
          }
        }
      }

      this.emitHook("websocket:disconnected", {
        connectionId,
        path,
        code,
        reason,
      });

      // Call onDisconnect handler if provided
      if (endpoint.onDisconnect) {
        Promise.resolve(
          endpoint.onDisconnect({ connectionId, userId, roomIds }),
        ).catch((error) => {
          this.log.error("Error in onDisconnect handler:", error);
        });
      }
    });

    ws.onError((error) => {
      this.log.error(`WebSocket error on ${connectionId}:`, error);
      this.emitHook("websocket:error:reported", {
        connectionId,
        path,
        error: error instanceof Error ? error : new AlephaError(String(error)),
      });
    });
  }

  /**
   * Emit a `websocket:*` observability hook. Fire-and-forget: a subscriber
   * must never be able to break the connection it is observing.
   */
  protected emitHook<
    K extends
      | "websocket:connected"
      | "websocket:disconnected"
      | "websocket:message:received"
      | "websocket:error:reported",
  >(name: K, payload: Parameters<typeof this.alepha.events.emit<K>>[1]): void {
    this.alepha.events.emit(name, payload, { catch: true }).catch((error) => {
      this.log.error(`Error emitting ${name}`, error);
    });
  }

  /**
   * Send message to local connections based on targeting criteria.
   * This is called by the topic service when a message is received.
   */
  protected async sendToLocalConnections(
    channelPath: string,
    message: any,
    criteria: {
      roomIds?: string[];
      userIds?: string[];
      connectionIds?: string[];
      exceptConnectionIds?: string[];
      exceptUserIds?: string[];
    },
  ): Promise<void> {
    const targetConnections = new Set<string>();

    // Which room made a connection a target, so the frame can say so. A client
    // holds ONE socket for every room it subscribed to; without this it cannot
    // tell which of its handlers a message belongs to.
    const targetRooms = new Map<string, string>();

    const isOnChannel = (connId: string) => {
      const conn = this.connections.get(connId);
      return conn?.channelPath === channelPath;
    };

    if (criteria.roomIds) {
      for (const roomId of criteria.roomIds) {
        const roomConns = this.roomManager.getRoomConnections(roomId);
        for (const connId of roomConns) {
          if (isOnChannel(connId)) {
            targetConnections.add(connId);
            if (!targetRooms.has(connId)) {
              targetRooms.set(connId, roomId);
            }
          }
        }
      }
    }

    if (criteria.userIds) {
      for (const userId of criteria.userIds) {
        const userConns = this.userConnections.get(userId);
        if (userConns) {
          for (const connId of userConns) {
            if (isOnChannel(connId)) {
              targetConnections.add(connId);
            }
          }
        }
      }
    }

    if (criteria.connectionIds) {
      for (const connId of criteria.connectionIds) {
        if (isOnChannel(connId)) {
          targetConnections.add(connId);
        }
      }
    }

    if (!criteria.roomIds && !criteria.userIds && !criteria.connectionIds) {
      for (const conn of this.connections.values()) {
        if (conn.channelPath === channelPath) {
          targetConnections.add(conn.id);
        }
      }
    }

    if (criteria.exceptConnectionIds) {
      for (const connId of criteria.exceptConnectionIds) {
        targetConnections.delete(connId);
      }
    }

    if (criteria.exceptUserIds) {
      for (const userId of criteria.exceptUserIds) {
        const userConns = this.userConnections.get(userId);
        if (userConns) {
          for (const connId of userConns) {
            targetConnections.delete(connId);
          }
        }
      }
    }

    const serializedByRoom = new Map<string, string>();
    const serialize = (roomId: string | undefined): string => {
      if (!roomId) {
        return JSON.stringify(message);
      }

      let serialized = serializedByRoom.get(roomId);
      if (!serialized) {
        serialized = JSON.stringify({
          ...message,
          [WebSocketChannelConnection.ROOM_MARKER]: roomId,
        });
        serializedByRoom.set(roomId, serialized);
      }
      return serialized;
    };

    await Promise.all(
      Array.from(targetConnections).map(async (connId) => {
        const conn = this.connections.get(connId);
        if (conn) {
          try {
            await conn.send(serialize(targetRooms.get(connId)));
          } catch (error) {
            this.log.error(`Failed to send to connection ${connId}:`, error);
          }
        }
      }),
    );
  }

  // -------------------------------------------------------------------------------------------------------------------

  protected async onServerConfigure(): Promise<void> {}
  protected async onServerStart(): Promise<void> {}
  protected async onServerReady(): Promise<void> {}
  protected async onServerStop(): Promise<void> {}

  protected readonly configure = $hook({
    on: "configure",
    handler: async () => {
      if (this.alepha.isServerless()) {
        return;
      }
      await this.onServerConfigure();
    },
  });

  protected readonly start = $hook({
    on: "start",
    handler: async () => {
      if (this.alepha.isServerless()) {
        this.log.debug("WebSocket server disabled in serverless mode");
        return;
      }

      await this.onServerStart();
      this.running = true;

      // Idle-room sweep + liveness ping share one timer.
      this.roomSweeper = setInterval(() => {
        this.sweepIdleRooms();
        this.pingConnections();
      }, SocketWebSocketServerProvider.HEARTBEAT_MS);
      this.roomSweeper.unref?.();

      for (const path of this.endpoints.keys()) {
        this.log.debug(`WebSocket endpoint registered: ${path}`);
      }

      // Set up topic service message handler
      this.topicService.setMessageHandler(async (event) => {
        await this.sendToLocalConnections(event.channelPath, event.message, {
          roomIds: event.roomIds,
          userIds: event.userIds,
          connectionIds: event.connectionIds,
          exceptConnectionIds: event.exceptConnectionIds,
          exceptUserIds: event.exceptUserIds,
        });
      });

      this.log.info("WebSocket server OK", {
        channels: [...this.endpoints.keys(), ...this.roomEndpoints.keys()],
      });
    },
  });

  protected readonly ready = $hook({
    on: "ready",
    handler: async () => {
      if (this.alepha.isServerless() || !this.running) {
        return;
      }
      await this.onServerReady();
    },
  });

  protected readonly stop = $hook({
    on: "stop",
    // Close active WebSockets with 1001 BEFORE the HTTP server (`Bun.serve` /
    // `node:http`) tears down its listeners and closes sockets with code 1000.
    priority: "first",
    handler: async () => {
      if (!this.running) {
        return;
      }
      this.running = false;

      if (this.roomSweeper) {
        clearInterval(this.roomSweeper);
        this.roomSweeper = undefined;
      }

      // Stop every room tick loop so open timers cannot keep the process alive.
      for (const engine of this.roomEngines.values()) engine.dispose();
      this.roomEngines.clear();
      this.roomEngineTouched.clear();
      this.sockets.clear();

      // Close all connections (collect into array to avoid mutation during iteration)
      const connections = Array.from(this.connections.values());
      for (const connection of connections) {
        await connection.close(1001, "Server shutting down");
      }

      await this.onServerStop();

      this.log.info("WebSocket server closed");
    },
  });
}

// ---------------------------------------------------------------------------------------------------------------------

export class SocketWebSocketConnection implements WebSocketConnection {
  protected readonly log = $logger();
  protected readonly schemaValidator = $inject(SchemaValidator);

  public readonly id: string;
  public readonly userId: string | undefined;
  public readonly roomIds: string[];
  protected readonly ws: LiveSocket;
  protected readonly provider: SocketWebSocketServerProvider;
  protected readonly endpoint: WebSocketPrimitiveOptions<any, any>;

  constructor(
    id: string,
    userId: string | undefined,
    roomIds: string[],
    ws: LiveSocket,
    provider: SocketWebSocketServerProvider,
    endpoint: WebSocketPrimitiveOptions<any, any>,
  ) {
    this.id = id;
    this.userId = userId;
    this.roomIds = roomIds;
    this.ws = ws;
    this.provider = provider;
    this.endpoint = endpoint;
  }

  public get channelPath(): string {
    return this.endpoint.channel.options.path;
  }

  public get readyState(): WebSocketState {
    return this.ws.readyState as unknown as WebSocketState;
  }

  public async send(message: any): Promise<void> {
    if (this.ws.readyState !== SocketWebSocketServerProvider.SOCKET_OPEN) {
      throw new AlephaError("WebSocket is not open");
    }

    const data =
      typeof message === "string" ? message : JSON.stringify(message);
    await this.ws.send(data);
  }

  public async close(code?: number, reason?: string): Promise<void> {
    this.ws.close(code, reason);
  }

  public async handleMessage(data: any): Promise<void> {
    try {
      const rawMessage = typeof data === "string" ? data : data.toString();
      let parsed: any;

      try {
        parsed = JSON.parse(rawMessage);
      } catch {
        this.log.warn("Received non-JSON message");
        return;
      }

      // Extract roomId from message (or use first room in connection's rooms).
      // A frame-level roomId is only honored for rooms this connection
      // actually joined — otherwise a client in room A could address (and
      // broadcast into) any room B per-frame. Cloudflare refuses cross-room
      // replies outright (assertReplyRoom); Node and Bun must not be laxer.
      const claimedRoomId = parsed.roomId;
      const defaultRoomId = this.roomIds[0] || "default";
      let roomId = defaultRoomId;
      if (claimedRoomId && claimedRoomId !== defaultRoomId) {
        if (this.roomIds.includes(claimedRoomId)) {
          roomId = claimedRoomId;
        } else {
          this.log.warn(
            `Connection ${this.id} addressed room '${claimedRoomId}' it has not joined — ignoring frame roomId`,
            { joined: this.roomIds },
          );
        }
      }

      const message = parsed.message || parsed;

      // Validate message against schema (out = client→server)
      const outSchema = this.endpoint.channel.options.schema.out;
      try {
        this.schemaValidator.validate(outSchema, message);
      } catch (err) {
        throw new WebSocketValidationError(
          `Message validation failed: ${(err as Error).message}`,
        );
      }

      const reply = async (options: {
        message: any;
        roomId?: string;
        exceptSelf?: boolean;
        exceptConnectionIds?: string[];
        exceptUserIds?: string[];
      }) => {
        const targetRoomId = options.roomId || roomId;
        const exceptConnectionIds = [...(options.exceptConnectionIds ?? [])];

        if (options.exceptSelf) {
          exceptConnectionIds.push(this.id);
        }

        await this.provider.emit(this.endpoint.channel.options.path, {
          message: options.message,
          roomId: targetRoomId,
          exceptConnectionIds,
          exceptUserIds: options.exceptUserIds,
        });
      };

      const context: WebSocketHandlerContext<any, any> = {
        connectionId: this.id,
        userId: this.userId,
        roomId,
        message,
        reply,
      };

      await this.endpoint.handler(context);
    } catch (error) {
      this.log.error(`Error handling WebSocket message on ${this.id}:`, error);

      // Send error back to client (best-effort, may not match channel schema)
      try {
        await this.send({
          error: error instanceof Error ? error.message : "Unknown error",
        });
      } catch {
        // Connection may already be closed
      }
    }
  }
}
