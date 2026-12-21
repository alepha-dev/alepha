import {
  type Alepha,
  AlephaError,
  RuntimeRulesProvider,
  SchemaValidator,
} from "alepha";
import { ActorHostRuntime } from "alepha/actor";

import type {
  RoomClock,
  RoomPrimitiveOptions,
  RoomSocket,
} from "../interfaces/RoomInterfaces.ts";
import type { WebSocketPrimitiveOptions } from "../interfaces/WebSocketInterfaces.ts";
import { WebSocketChannelConnection } from "../services/WebSocketClient.ts";
import { WebSocketProtocol } from "../services/WebSocketProtocol.ts";
import { RoomEngine } from "./RoomEngine.ts";
import { WebSocketServerProvider } from "./WebSocketServerProvider.ts";

/**
 * Per-socket attachment persisted via the hibernation API's
 * `serializeAttachment` / `deserializeAttachment`, so identity survives the
 * Durable Object being evicted and re-hydrated between messages.
 */
export interface WsAttachment {
  connectionId: string;
  userId?: string;
  roomId: string;
  channelPath: string;
  /**
   * The upgrade URL's query parameters (last value per key), carried through
   * the hibernation attachment so `RoomSocket.query` survives isolate resets.
   * The Node provider exposes the same map; without it here, an application
   * that names the joining entity by query hint (`?hero=…`) refuses every
   * join on workerd while working perfectly in dev.
   */
  query?: Record<string, string>;
}

/**
 * Minimal slice of the Cloudflare Durable Object state (`DurableObjectState`)
 * this class depends on. Kept local (rather than importing the real type from
 * `cloudflare:workers`) so this file has zero runtime or type dependency on
 * the `cloudflare:workers` module and can be constructed with a plain fake in
 * tests run under Vitest.
 */
export interface WebSocketRoomState {
  /**
   * Accept a raw WebSocket and put it under hibernation management.
   */
  acceptWebSocket(ws: any): void;

  /**
   * All WebSockets currently held by this Durable Object (including
   * hibernated ones).
   */
  getWebSockets(): any[];

  /**
   * Durable Object storage, used only to schedule the tick-loop watchdog
   * alarm. Optional so this class stays constructible with a plain fake in
   * tests that don't exercise the watchdog.
   */
  storage?: {
    setAlarm(scheduledTime: number): void | Promise<void>;
  };
}

/**
 * All the logic for hosting one room's hibernatable WebSockets on Cloudflare.
 *
 * This class holds zero dependency on `cloudflare:workers` so it can be
 * unit-tested directly under Vitest (where that module does not exist). The
 * thin `AlephaWebSocketDurableObject` wrapper (which does import
 * `cloudflare:workers`) simply constructs one of these with its own
 * `ctx`/`env` and forwards every Durable Object entry point to it.
 *
 * One instance per `channelPath:roomId` (addressed by the provider via
 * idFromName). Uses the WebSocket Hibernation API so idle rooms cost nothing
 * and survive isolate eviction. The user's `$websocket` handler runs INSIDE
 * this object, so `reply()` fans out over this room's own sockets with no
 * cross-isolate hop. The Durable Object replaces the `$topic` bus used by the
 * Node provider.
 */
export class WebSocketRoom {
  /**
   * The Durable Object's own wall clock, driving a room's tick loop. The
   * isolate stays alive while the room holds an accepted WebSocket, so a
   * `setInterval` here keeps ticking for as long as the game is live and stops
   * costing anything the moment the room empties. Injectable so tests drive a
   * deterministic clock.
   */
  protected static readonly DEFAULT_CLOCK: RoomClock = {
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval: (handle) =>
      clearInterval(handle as ReturnType<typeof setInterval>),
    // alepha-allow no-date-now: `now` is already an injectable seam, overridden wherever the clock needs to be controlled
    now: () => Date.now(),
  };

  /**
   * How often the watchdog alarm fires while a room holds sockets. It exists
   * to recover from a rare mid-connection isolate reset: the hibernation API
   * keeps the sockets, but our in-memory engine is gone, so nothing is
   * ticking. The alarm re-hydrates the forgotten sockets (which restarts the
   * loop) even with no inbound traffic to trigger it.
   */
  protected readonly ALARM_INTERVAL_MS = 10_000;

  /**
   * One {@link RoomEngine} per `channelPath:roomId` hosted in this Durable
   * Object (in practice a DO is a single room, but keyed for safety).
   * Engines and their application state reset when this host is recreated.
   */
  protected readonly roomEngines = new Map<string, RoomEngine<any, any, any>>();
  /**
   * Volatile per-connection application data bags, keyed by connectionId.
   * Attachments retain identity, but these values reset on host recreation.
   */
  protected readonly dataBags = new Map<string, Record<string, unknown>>();
  /**
   * Connection ids currently joined to their engine (for rehydrate).
   */
  protected readonly joined = new Set<string>();
  /**
   * Whether a watchdog alarm is currently scheduled.
   */
  protected alarmScheduled = false;

  protected readonly ctx: WebSocketRoomState;
  protected readonly env: Record<string, unknown>;
  protected readonly clock: RoomClock;
  protected readonly protocol = new WebSocketProtocol();

  constructor(
    ctx: WebSocketRoomState,
    env: Record<string, unknown>,
    clock: RoomClock = WebSocketRoom.DEFAULT_CLOCK,
  ) {
    this.ctx = ctx;
    this.env = env;
    this.clock = clock;
  }

  /**
   * Upgrade entry. Forwarded here by the worker `fetch` handler with the
   * resolved identity on internal headers.
   */
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const channelPath =
      request.headers.get("x-alepha-ws-channel") ?? url.pathname;
    const roomId = request.headers.get("x-alepha-ws-room") ?? "default";
    const userId = request.headers.get("x-alepha-ws-user") ?? undefined;
    const connectionId =
      request.headers.get("x-alepha-ws-conn") ?? `ws-${crypto.randomUUID()}`;
    const query = Object.fromEntries(url.searchParams);
    const protocol = this.protocol.answer(
      request.headers.get("sec-websocket-protocol") ?? undefined,
    );

    // Decided BEFORE accepting, so the new socket is not in its own tally.
    const refusal = await this.refuseUpgrade(channelPath, roomId, userId);

    const { client, server } = this.createSocketPair();
    this.ctx.acceptWebSocket(server);

    if (refusal) {
      // Accepted and then closed, rather than answering a non-101 status:
      // that is how the client learns WHY. Node closes with 1008 after the
      // upgrade for the same reasons, and these are the same codes and
      // reasons, so a client cannot tell the two engines apart.
      //
      // No attachment is ever serialized on this socket, so `webSocketClose`
      // sees a null attachment and leaves it alone.
      server.close(refusal.code, refusal.reason);
      return this.upgradeResponse(client, protocol);
    }

    const attachment: WsAttachment = {
      connectionId,
      userId,
      roomId,
      channelPath,
      query,
    };
    server.serializeAttachment(attachment);

    await this.onSocketOpen(server, attachment);

    return this.upgradeResponse(client, protocol);
  }

  /**
   * Build the pair of sockets an upgrade hands out.
   *
   * A seam, not indirection for its own sake: `WebSocketPair` is a workerd
   * global with no Node equivalent, so without it `fetch` cannot be reached
   * from a spec at all - which is how the per-user cap came to be wired into
   * `fetch` on one engine and nowhere on the other.
   */
  protected createSocketPair(): { client: any; server: any } {
    // @ts-expect-error WebSocketPair is a Workers runtime global, not available in Node's lib.dom types.
    const pair = new WebSocketPair();
    return { client: pair[0], server: pair[1] };
  }

  /**
   * The 101 handshake response. A seam for the same reason as
   * {@link createSocketPair}: Node's `Response` rejects a 101 status outright,
   * and `webSocket` is a Workers-only `ResponseInit` extension.
   */
  protected upgradeResponse(client: any, protocol?: string): Response {
    return new Response(null, {
      status: 101,
      // @ts-expect-error `webSocket` on ResponseInit is a Workers-only extension not present in lib.dom's Response type.
      webSocket: client,
      ...(protocol ? { headers: { "sec-websocket-protocol": protocol } } : {}),
    });
  }

  /**
   * Post-accept admission, shared by the real `fetch` and by tests (which
   * cannot construct a Workers `WebSocketPair`). Routes a stateful `$room`
   * socket into its engine's join lifecycle, or falls back to the stateless
   * `$websocket` `onConnect`.
   */
  protected async onSocketOpen(
    server: any,
    attachment: WsAttachment,
  ): Promise<void> {
    const { channelPath, roomId, connectionId, userId } = attachment;
    const roomEngine = await this.getRoomEngine(channelPath, roomId);
    if (roomEngine) {
      await roomEngine.join(this.roomSocket(server, attachment));
      this.joined.add(connectionId);
      this.scheduleAlarm();
      return;
    }
    await this.withEndpoint(channelPath, async (endpoint) => {
      await endpoint.onConnect?.({ connectionId, userId, roomIds: [roomId] });
    });
  }

  /**
   * Watchdog entry point, invoked by the Durable Object runtime. Re-hydrates
   * any sockets the in-memory engine forgot (after an isolate reset)  -  which
   * restarts the tick loop  -  then re-arms itself while the room still holds
   * sockets. Never throws: a throwing alarm would be retried in a hot loop.
   */
  async alarm(): Promise<void> {
    this.alarmScheduled = false;
    try {
      await this.ensureStarted();
      await this.rehydrate();
    } catch (error) {
      this.safeLog("error", "Error in room watchdog alarm", error);
    }
    if (this.ctx.getWebSockets().length > 0) this.scheduleAlarm();
  }

  /**
   * Re-join every hibernation socket the engine does not currently know about.
   * `RoomEngine.join` restarts the tick loop, so this is what brings a room
   * back to life after its isolate was reset. The room *state* is not restored
   * (in-memory state cannot survive eviction)  -  connectivity and the loop are.
   */
  protected async rehydrate(): Promise<void> {
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as WsAttachment | null;
      if (!att) continue;
      const roomEngine = await this.getRoomEngine(att.channelPath, att.roomId);
      if (roomEngine && !this.joined.has(att.connectionId)) {
        await roomEngine.join(this.roomSocket(ws, att));
        this.joined.add(att.connectionId);
      }
    }
  }

  /**
   * Arm the watchdog alarm, unless storage is unavailable or one is pending.
   */
  protected scheduleAlarm(): void {
    if (this.alarmScheduled || !this.ctx.storage) return;
    this.alarmScheduled = true;
    void this.ctx.storage.setAlarm(this.clock.now() + this.ALARM_INTERVAL_MS);
  }

  /**
   * Hibernation-API message entry point, invoked by the Durable Object
   * wrapper for every inbound client frame.
   */
  async webSocketMessage(ws: any, data: string | ArrayBuffer): Promise<void> {
    // `webSocketClose` already null-checks this; without the same guard here a
    // frame arriving on a socket whose attachment is gone crashed with 1011.
    const att = ws.deserializeAttachment() as WsAttachment | null;
    if (!att) {
      return;
    }
    const raw =
      typeof data === "string" ? data : new TextDecoder().decode(data);

    const roomEngine = await this.getRoomEngine(att.channelPath, att.roomId);
    if (roomEngine) {
      // Rehydrate after an isolate reset: re-join the socket the engine forgot.
      if (!this.joined.has(att.connectionId)) {
        await roomEngine.join(this.roomSocket(ws, att));
        this.joined.add(att.connectionId);
      }
      let parsed: any;
      try {
        parsed = JSON.parse(raw);
      } catch {
        this.safeLog(
          "warn",
          `Received non-JSON room message on ${att.connectionId}`,
        );
        return;
      }
      await roomEngine.message(att.connectionId, parsed?.message ?? parsed);
      return;
    }

    await this.handleRawMessage(ws, att, raw);
  }

  /**
   * Hibernation-API close entry point, invoked by the Durable Object wrapper
   * when a client socket disconnects.
   */
  async webSocketClose(ws: any): Promise<void> {
    const att = ws.deserializeAttachment() as WsAttachment | null;
    if (!att) return;

    const roomEngine = await this.getRoomEngine(att.channelPath, att.roomId);
    if (roomEngine) {
      await roomEngine.leave(att.connectionId);
      this.joined.delete(att.connectionId);
      this.dataBags.delete(att.connectionId);
      // As on Node: only this engine, and only once no join is pending.
      const key = `${att.channelPath}:${att.roomId}`;
      if (roomEngine.idle && this.roomEngines.get(key) === roomEngine) {
        this.roomEngines.delete(key);
      }
      return;
    }

    await this.withEndpoint(att.channelPath, async (endpoint) => {
      await endpoint.onDisconnect?.({
        connectionId: att.connectionId,
        userId: att.userId,
        roomIds: [att.roomId],
      });
    });
  }

  /**
   * RPC invoked by the Cloudflare provider to run a server-side room method
   * (the coordinator/presence seam). The channel/room come as arguments because
   * an RPC  -  unlike an upgrade  -  carries no headers.
   */
  async callRoom(
    channelPath: string,
    roomId: string,
    method: string,
    args: unknown[] = [],
  ): Promise<unknown> {
    const roomEngine = await this.getRoomEngine(channelPath, roomId);
    if (!roomEngine) {
      throw new AlephaError(
        `No room endpoint registered for channel '${channelPath}'.`,
      );
    }
    return roomEngine.call(method, args);
  }

  /**
   * RPC invoked by the Cloudflare provider for server-initiated, room-scoped
   * broadcasts.
   */
  async broadcast(
    message: unknown,
    criteria: { exceptConnectionIds?: string[]; exceptUserIds?: string[] } = {},
  ): Promise<void> {
    this.broadcastLocal(
      message,
      new Set(criteria.exceptConnectionIds ?? []),
      new Set(criteria.exceptUserIds ?? []),
    );
  }

  /**
   * Parse + validate an inbound client message, then run the endpoint handler
   * with a room-scoped reply(). Extracted from webSocketMessage so it is unit
   * testable without the hibernation runtime.
   *
   * Mirrors `NodeWebSocketConnection.handleMessage`'s error handling so both
   * providers behave the same way from the client's point of view: malformed
   * JSON is logged and dropped, and any error thrown by schema validation or
   * the user's handler is logged, reported back to the offending socket on a
   * best-effort basis, and swallowed  -  never rethrown. On real Durable Object
   * hibernation, an uncaught throw out of `webSocketMessage` closes the
   * socket with code 1011 and no client-visible reason, so this connection
   * must stay open through handler errors the same way the Node path does.
   */
  protected async handleRawMessage(
    ws: any,
    att: WsAttachment,
    raw: string,
  ): Promise<void> {
    await this.withEndpoint(att.channelPath, async (endpoint) => {
      let parsed: any;
      try {
        parsed = JSON.parse(raw);
      } catch {
        this.safeLog(
          "warn",
          `Received non-JSON WebSocket message on ${att.connectionId}`,
        );
        return;
      }
      const message = parsed.message ?? parsed;

      try {
        this.getAlepha()
          .inject(SchemaValidator)
          .validate(endpoint.channel.options.schema.out, message);

        const reply = async (opts: {
          message: unknown;
          roomId?: string;
          exceptSelf?: boolean;
          exceptConnectionIds?: string[];
          exceptUserIds?: string[];
        }) => {
          this.assertReplyRoom(opts.roomId, att.roomId);
          const except = new Set(opts.exceptConnectionIds ?? []);
          if (opts.exceptSelf) except.add(att.connectionId);
          this.broadcastLocal(
            opts.message,
            except,
            new Set(opts.exceptUserIds ?? []),
          );
        };

        const runtimeRules = this.getAlepha().inject(RuntimeRulesProvider);
        await runtimeRules.runUnit(
          {
            kind: "message",
            route: endpoint.channel.options.path ?? att.channelPath,
            overrides: endpoint.rules,
          },
          () =>
            endpoint.handler({
              connectionId: att.connectionId,
              userId: att.userId,
              roomId: att.roomId,
              message,
              reply,
            }),
        );
      } catch (error) {
        this.safeLog(
          "error",
          `Error handling WebSocket message on ${att.connectionId}:`,
          error,
        );
        try {
          ws.send(
            JSON.stringify({
              error: error instanceof Error ? error.message : "Unknown error",
            }),
          );
        } catch {
          // socket may already be closing/closed  -  nothing more we can do
        }
      }
    });
  }

  /**
   * Guard for `reply({ roomId })` on Cloudflare. `reply()` always fans out
   * over THIS Durable Object's own room (see `broadcastLocal`)  -  there is no
   * cross-DO hop like the Node provider's `$topic` bus has. So a handler
   * that requests a *different* room's id would otherwise be silently
   * ignored and the message would land in the sender's own room instead of
   * the one it asked for. Fail loud instead of letting that mismatch pass
   * unnoticed.
   *
   * No-ops when `optsRoomId` is `undefined`/`null` (the common case: no
   * explicit room requested) or equal to the connection's own room.
   */
  protected assertReplyRoom(
    optsRoomId: string | undefined,
    attRoomId: string,
  ): void {
    if (optsRoomId != null && optsRoomId !== attRoomId) {
      throw new AlephaError(
        `Cloudflare WebSocket provider: reply() cannot target a different room (roomId '${optsRoomId}' != connection room '${attRoomId}'); cross-room targeting is not supported  -  use the same room or emit() from a server handler.`,
      );
    }
  }

  /**
   * Send a message to every socket held by this Durable Object, skipping
   * excepted connection ids and every socket of an excepted user (read off
   * the socket's attachment, as Node reads it off the connection).
   */
  protected broadcastLocal(
    message: unknown,
    except: Set<string>,
    exceptUsers: Set<string> = new Set(),
  ): void {
    const serialized =
      typeof message === "string" ? message : JSON.stringify(message);

    // Stamp the room the same way the Node provider does, so a client
    // dispatches by room on both runtimes. Pre-serialized string payloads are
    // passed through untouched.
    const serializedByRoom = new Map<string, string>();
    const forRoom = (roomId: string | undefined): string => {
      if (!roomId || typeof message === "string") {
        return serialized;
      }

      let labelled = serializedByRoom.get(roomId);
      if (!labelled) {
        labelled = JSON.stringify({
          ...(message as Record<string, unknown>),
          [WebSocketChannelConnection.ROOM_MARKER]: roomId,
        });
        serializedByRoom.set(roomId, labelled);
      }
      return labelled;
    };

    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as WsAttachment | null;
      if (att && except.has(att.connectionId)) continue;
      if (att?.userId && exceptUsers.has(att.userId)) continue;
      try {
        ws.send(forRoom(att?.roomId));
      } catch (error) {
        this.safeLog(
          "warn",
          `Failed to send to WebSocket ${att?.connectionId ?? "unknown"}:`,
          error,
        );
      }
    }
  }

  protected getAlepha(): Alepha {
    return ActorHostRuntime.resolve(this.env);
  }

  /**
   * Best-effort structured log via the app logger (`Alepha.log`). Never
   * throws: if no Alepha instance is available yet  -  `broadcastLocal` can be
   * reached from the public `broadcast()` RPC before any socket has ever
   * called `withEndpoint` in this isolate  -  this silently no-ops rather than
   * crashing the caller over a logging convenience.
   */
  protected safeLog(
    level: "warn" | "error",
    message: string,
    data?: unknown,
  ): void {
    try {
      this.getAlepha().log?.[level]?.(message, data);
    } catch {
      // no Alepha instance available yet  -  nothing to log to
    }
  }

  /**
   * Why this upgrade must not be admitted, or `undefined` to let it through.
   *
   * One place, so `fetch` cannot grow a check that some callers skip, and so
   * every refusal leaves by the same door: accepted, then closed with a code
   * the client can read.
   */
  protected async refuseUpgrade(
    channelPath: string,
    roomId: string,
    userId: string | undefined,
  ): Promise<{ code: number; reason: string } | undefined> {
    if (await this.isInvalidRoomId(channelPath, roomId)) {
      return { code: 1008, reason: "Invalid room id" };
    }
    if (await this.isOverConnectionLimit(channelPath, userId)) {
      return { code: 1008, reason: "Max connections per user exceeded" };
    }
    return undefined;
  }

  /**
   * Whether the channel declares a `schema.roomId` this id does not satisfy.
   *
   * The literal `default` is never checked: it is the framework's own
   * fallback for a client that named no room, not something a client chose,
   * and a channel declaring `z.uuid()` would otherwise refuse every
   * connection that simply omitted the parameter.
   */
  protected async isInvalidRoomId(
    channelPath: string,
    roomId: string,
  ): Promise<boolean> {
    if (roomId === "default") return false;

    const alepha = await this.ensureStarted();
    const provider = alepha.inject(WebSocketServerProvider);
    const channel =
      provider.getRoomEndpoint(channelPath)?.channel ??
      provider.getEndpoint(channelPath)?.channel;
    const schema = channel?.options.schema.roomId;
    if (!schema) return false;

    if (schema.safeParse(roomId).success) return false;

    this.safeLog("warn", `Rejected room id '${roomId}' on ${channelPath}`);
    return true;
  }

  /**
   * Whether this user already holds this room's per-user cap.
   *
   * ⚠️ The cap is PER ROOM here, where Node's is per endpoint. A Durable
   * Object is one `channelPath:roomId`, and it is the only thing that knows
   * its own sockets: counting across rooms would need a second coordinator
   * object on the path of every upgrade, which is a real cost for a limit
   * meant to stop one user opening tabs without end. The guide says so.
   *
   * Within the room the count is exact, because the DO owns every socket in
   * it - including hibernated ones, which is why this reads
   * `getWebSockets()` rather than any in-memory map.
   */
  protected async isOverConnectionLimit(
    channelPath: string,
    userId: string | undefined,
  ): Promise<boolean> {
    if (!userId) return false;

    const alepha = await this.ensureStarted();
    const provider = alepha.inject(WebSocketServerProvider);
    const limit =
      provider.getRoomEndpoint(channelPath)?.maxConnectionsPerUser ??
      provider.getEndpoint(channelPath)?.maxConnectionsPerUser;
    if (!limit) return false;

    let held = 0;
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as WsAttachment | null;
      if (att?.userId === userId) held++;
    }

    if (held < limit) return false;

    this.safeLog("warn", `User ${userId} exceeded max connections (${limit})`);
    return true;
  }

  /**
   * Boot the shared app graph on first use (bind this Durable Object's env),
   * then run fn with the endpoint registered for channelPath. No-op if no
   * such endpoint is registered.
   */
  protected async withEndpoint(
    channelPath: string,
    fn: (endpoint: WebSocketPrimitiveOptions<any, any>) => Promise<void>,
  ): Promise<void> {
    const alepha = await this.ensureStarted();
    const endpoint = alepha
      .inject(WebSocketServerProvider)
      .getEndpoint(channelPath);
    if (endpoint) await this.onPrimary(alepha, () => fn(endpoint));
  }

  /**
   * Run `fn` in a context of its own whose D1 session, when sessions are on,
   * starts on the primary.
   *
   * A socket frame carries no bookmark, so the session would otherwise start
   * `first-unconstrained` and may read a replica that has not yet received
   * the rows the frame answers: a client told about a row over the socket
   * reacts in milliseconds, and its reply then found nothing. The queue and
   * cron handlers start on the primary for the same reason. A context of its
   * own also keeps one frame's session from serving the next. A no-op when
   * sessions are off.
   */
  protected onPrimary<R>(alepha: Alepha, fn: () => Promise<R>): Promise<R> {
    return alepha.context.run(() => {
      alepha.store.set("alepha.orm.d1.bookmark", "first-primary", {
        skipEvents: true,
      });
      return fn();
    });
  }

  /**
   * Boot the shared app graph on first use (binding this Durable Object's env).
   * Idempotent and re-entrant, so cold-start safe.
   */
  protected async ensureStarted(): Promise<Alepha> {
    return this.getAlepha().inject(ActorHostRuntime).ensureStarted(this.env);
  }

  /**
   * Get or create the {@link RoomEngine} for one `channelPath:roomId`, or
   * `undefined` if that channel is a stateless `$websocket` rather than a
   * stateful `$room`. The engine validates client frames against the channel
   * `out` schema and ticks off this Durable Object's own clock.
   */
  protected async getRoomEngine(
    channelPath: string,
    roomId: string,
  ): Promise<RoomEngine<any, any, any> | undefined> {
    const key = `${channelPath}:${roomId}`;
    const existing = this.roomEngines.get(key);
    if (existing) return existing;

    const alepha = await this.ensureStarted();
    const endpoint = alepha
      .inject(WebSocketServerProvider)
      .getRoomEndpoint(channelPath) as
      | RoomPrimitiveOptions<any, any, any>
      | undefined;
    if (!endpoint) return undefined;

    const validator = alepha.inject(SchemaValidator);
    const outSchema = endpoint.channel.options.schema.out;
    const engine = new RoomEngine({
      roomId,
      clock: this.clock,
      options: endpoint,
      validate: (message) => validator.validate(outSchema, message),
      log: (level, message, data) => this.safeLog(level, message, data),
    });
    this.roomEngines.set(key, engine);
    return engine;
  }

  /**
   * Adapt one hibernation WebSocket into a {@link RoomSocket}. The per-
   * connection data bag is held in-memory keyed by connectionId  -  it survives
   * for as long as the isolate stays warm (an actively-ticking room never
   * hibernates), and is rebuilt on an explicit rehydrate after an isolate
   * reset.
   */
  protected roomSocket(ws: any, att: WsAttachment): RoomSocket {
    let data = this.dataBags.get(att.connectionId);
    if (!data) {
      data = {};
      this.dataBags.set(att.connectionId, data);
    }
    return {
      id: att.connectionId,
      userId: att.userId,
      query: att.query,
      data,
      sendRaw: (payload) => {
        try {
          ws.send(payload);
        } catch (error) {
          this.safeLog("warn", `Failed to send to ${att.connectionId}`, error);
        }
      },
      close: (code, reason) => {
        try {
          ws.close(code, reason);
        } catch {
          // socket may already be closing/closed
        }
      },
    };
  }
}
