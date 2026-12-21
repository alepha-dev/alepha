import {
  $inject,
  Alepha,
  AlephaError,
  MIDDLEWARE_PROTECTED,
  type Middleware,
  PipelineHandler,
} from "alepha";
import { OPTIONS } from "alepha/internal";
import { HttpError, RequestOriginPolicy } from "alepha/server";

import type { RoomPrimitiveOptions } from "../interfaces/RoomInterfaces.ts";
import type {
  EmitOptions,
  WebSocketAdmissionOptions,
  WebSocketAdmissionResult,
  WebSocketConnection,
  WebSocketHandshake,
  WebSocketPrimitiveOptions,
} from "../interfaces/WebSocketInterfaces.ts";
import type { TWSObject } from "../primitives/$channel.ts";
import { WebSocketProtocol } from "../services/WebSocketProtocol.ts";

/**
 * Abstract WebSocket server provider
 *
 * This class provides the base interface that must be implemented by
 * platform-specific providers: Node, and Cloudflare Durable Objects.
 */
export abstract class WebSocketServerProvider {
  public static readonly id: string =
    "alepha.websocket.WebSocketServerProvider";
  protected readonly alepha = $inject(Alepha);
  protected readonly originPolicy = $inject(RequestOriginPolicy);
  protected readonly protocol = $inject(WebSocketProtocol);

  /**
   * Register a WebSocket endpoint with its channel configuration
   */
  abstract registerEndpoint<
    TClient extends TWSObject,
    TServer extends TWSObject,
  >(config: WebSocketPrimitiveOptions<TClient, TServer>): void;

  /**
   * Look up a registered endpoint by its channel path.
   */
  abstract getEndpoint(
    channelPath: string,
  ): WebSocketPrimitiveOptions<any, any> | undefined;

  /**
   * Emit a message to clients based on targeting criteria
   *
   * This method distributes messages across all server instances via pub/sub.
   */
  abstract emit<TClient extends TWSObject>(
    channelPath: string,
    options: EmitOptions<TClient>,
  ): Promise<void>;

  /**
   * Get all active connections (local to this server instance)
   */
  abstract getConnections(): WebSocketConnection[];

  /**
   * Get connections in a specific room (local to this server instance)
   */
  abstract getRoomConnections(roomId: string): WebSocketConnection[];

  /**
   * Get connections for a specific user (local to this server instance)
   */
  abstract getUserConnections(userId: string): WebSocketConnection[];

  /**
   * Close a specific connection
   */
  abstract closeConnection(
    connectionId: string,
    code?: number,
    reason?: string,
  ): Promise<void>;

  // -------------------------------------------------------------------------
  // Stateful rooms ($room). A room is a stateful, optionally tick-driven
  // endpoint. Node hosts one RoomEngine per channel:room in-process;
  // Cloudflare hosts one Durable Object per channel:room.
  // -------------------------------------------------------------------------

  /**
   * Register a stateful room endpoint (the {@link RoomPrimitiveOptions} of a
   * `$room`).
   */
  abstract registerRoom(options: RoomPrimitiveOptions<any, any, any>): void;

  /**
   * Look up a registered room endpoint by its channel path.
   */
  abstract getRoomEndpoint(
    channelPath: string,
  ): RoomPrimitiveOptions<any, any, any> | undefined;

  /**
   * Invoke a server-side method on one room, by id. Brings a headless room to
   * life on first call.
   */
  abstract callRoom(
    channelPath: string,
    roomId: string,
    method: string,
    args?: unknown[],
  ): Promise<unknown>;

  /**
   * Push a server-initiated message to every socket in one live room. A no-op
   * if that room holds no connections.
   */
  abstract broadcastToRoom(
    channelPath: string,
    roomId: string,
    message: unknown,
    options?: { exceptConnectionIds?: string[] },
  ): Promise<void>;

  /**
   * Resolve the authenticated user id from a WebSocket handshake, using
   * alepha/security if it is registered. Browsers cannot set custom headers
   * on a WebSocket handshake, so credentials arrive as a cookie, as an
   * offered subprotocol ({@link WebSocketProtocol}) or as a query parameter
   * (e.g. ?token= / ?api_key=), and all are carried through to the security
   * resolvers via the url + headers passed here.
   *
   * Public because platform entry points (e.g. the generated Cloudflare
   * worker entry) resolve this provider by string injection and call it
   * cross-module at runtime, outside of the module's type graph.
   *
   * Returns undefined when security is not registered or no credential
   * resolves to a user.
   */
  public async resolveUserId(handshake: {
    url: string;
    headers: Record<string, string | undefined>;
  }): Promise<string | undefined> {
    let security: { resolveUserFromServerRequest: Function } | undefined;
    try {
      security = this.alepha.inject("alepha.security.SecurityProvider");
    } catch {
      return undefined;
    }

    this.convertProtocolToken(handshake);
    await this.convertSessionCookie(handshake);

    if (!security) {
      return undefined;
    }

    const user = await security.resolveUserFromServerRequest({
      url: handshake.url,
      headers: handshake.headers,
    });

    return user?.id;
  }

  /**
   * Turn a token offered as a subprotocol into an `Authorization` header.
   *
   * Unlike the cookie, it needs no origin check: a browser never attaches it
   * by itself, so only a page that already holds the token can send it. An
   * `Authorization` the client did set wins.
   */
  protected convertProtocolToken(handshake: {
    headers: Record<string, string | undefined>;
  }): void {
    if (handshake.headers.authorization) {
      return;
    }
    const token = this.protocol.tokenOf(
      handshake.headers["sec-websocket-protocol"],
    );
    if (token) {
      handshake.headers.authorization = `Bearer ${token}`;
    }
  }

  /**
   * Turn the session cookie of a trusted handshake into an `Authorization`
   * header, which is the only credential the security resolvers read.
   */
  protected async convertSessionCookie(handshake: {
    url: string;
    headers: Record<string, string | undefined>;
  }): Promise<void> {
    // Browser WebSocket handshakes cannot carry an `Authorization` header — the encrypted
    // session cookie is their only credential. HTTP requests get the cookie→authorization
    // conversion from ServerAuthProvider's `server:request:before` hook; an upgrade bypasses that
    // pipeline, so the equivalent conversion runs here before the resolver chain (whose
    // resolvers only read `authorization`).
    //
    // Only for an upgrade from this host, or from an origin the CORS
    // configuration lists explicitly: the browser attaches the cookie to a
    // handshake from ANY page, so without this a page on another site opened
    // a socket as the user (cross-site WebSocket hijacking). A refused
    // conversion leaves the upgrade anonymous, and the endpoint's own
    // `secure` or `authorize` decides. An upgrade carrying its own
    // `Authorization` (a native or server client) has no ambient credential
    // and is untouched.
    if (
      !handshake.headers.authorization &&
      handshake.headers.cookie &&
      this.isTrustedHandshakeOrigin(handshake)
    ) {
      try {
        const auth = this.alepha.inject("alepha.server.ServerAuthProvider") as {
          accessTokenFromCookieHeader(
            header: string,
          ): Promise<string | undefined>;
        };
        const token = await auth.accessTokenFromCookieHeader(
          handshake.headers.cookie,
        );
        if (token) {
          handshake.headers.authorization = `Bearer ${token}`;
        }
      } catch {
        // No auth module registered — bearer-only apps keep working unchanged.
      }
    }
  }

  /**
   * Whether a handshake's `Origin` may carry the session cookie: this host,
   * or an origin listed explicitly in CORS. A missing `Origin` is refused,
   * since every browser sends one on a WebSocket handshake.
   */
  protected isTrustedHandshakeOrigin(handshake: {
    url: string;
    headers: Record<string, string | undefined>;
  }): boolean {
    let host = handshake.headers.host;
    if (!host) {
      try {
        host = new URL(handshake.url).host;
      } catch {
        host = undefined;
      }
    }
    return this.originPolicy.isTrustedOrigin(
      handshake.headers.origin,
      host ?? "",
    );
  }

  /**
   * Decide a handshake before any socket exists, and name the room it lands
   * in.
   *
   * Two ways in, chosen by the endpoint:
   *
   * - **`authorize`**: the endpoint's own hook decides. It is for a credential
   *   that names a machine rather than a person, so it never touches the
   *   security realm, and the room it returns REPLACES whatever the URL asked
   *   for. `undefined` is a refusal. A throw is not: it propagates, so the
   *   caller answers 503 rather than a 401 that a well-behaved machine reads
   *   as "your credential was revoked, stop retrying".
   * - otherwise **`resolveUserId`** plus `secure`: the session path, as it
   *   always was. A resolver failure is logged and read as anonymous, which
   *   is what the worker entry did before this method existed; on a `secure`
   *   endpoint anonymous is a refusal anyway.
   *
   * On the session path (`use` or `secure`), the endpoint's `canJoin` then
   * checks every room the URL names against the user just resolved.
   *
   * One method rather than two call sites agreeing, because the Node upgrade
   * and the generated Cloudflare worker entry both have to make exactly this
   * decision, and the worker entry reaches this provider by string injection,
   * where no type can hold the two in step.
   *
   * Public for the same reason {@link resolveUserId} is.
   */
  public async admit(
    endpoint: WebSocketAdmissionOptions | undefined,
    handshake: WebSocketHandshake,
  ): Promise<WebSocketAdmissionResult> {
    if (endpoint?.authorize) {
      this.convertProtocolToken(handshake);
      const admission = await endpoint.authorize(handshake);
      if (!admission) {
        return { accepted: false };
      }
      return {
        accepted: true,
        userId: admission.userId,
        roomId: admission.roomId,
      };
    }

    if (endpoint?.use?.length) {
      const admission = await this.admitThrough(endpoint.use, handshake);
      return await this.admitRooms(endpoint, handshake, admission);
    }

    let userId: string | undefined;
    try {
      userId = await this.resolveUserId(handshake);
    } catch (error) {
      this.alepha.log?.warn("Failed to resolve WebSocket user identity", error);
    }
    if (endpoint?.secure && !userId) {
      return { accepted: false };
    }
    return await this.admitRooms(endpoint, handshake, {
      accepted: true,
      userId,
    });
  }

  /**
   * Ask the endpoint's `canJoin` about every room the handshake names, once
   * the session has decided who is connecting.
   *
   * `secure` and `use` say WHO may connect; they never looked at the room,
   * so a signed-in user could join any room id they typed. A private room
   * needs both answers, and only the endpoint knows who belongs where. A
   * `false` for any room refuses the whole handshake with a 403, the same
   * answer for a room that does not exist and one the user is not in.
   */
  protected async admitRooms(
    endpoint: WebSocketAdmissionOptions | undefined,
    handshake: WebSocketHandshake,
    admission: WebSocketAdmissionResult,
  ): Promise<WebSocketAdmissionResult> {
    if (!admission.accepted || !endpoint?.canJoin) {
      return admission;
    }
    const url = new URL(handshake.url, "http://localhost");
    for (const roomId of this.extractRoomIds(url)) {
      const allowed = await endpoint.canJoin({
        userId: admission.userId,
        roomId,
        handshake,
      });
      if (!allowed) {
        return { accepted: false, status: 403 };
      }
    }
    return admission;
  }

  /**
   * The room a socket on `url` lands in when admission named none: the first
   * of {@link extractRoomIds}, so always one `canJoin` was asked about.
   *
   * Public for the generated Cloudflare worker entry, which routes the socket
   * to that room's Durable Object: it used to parse the URL itself, by a rule
   * of its own, and `?roomIds=,b` landed in `default`, which `canJoin` was
   * never asked about.
   */
  public roomIdFor(url: URL | string): string {
    return this.extractRoomIds(
      typeof url === "string" ? new URL(url, "http://localhost") : url,
    )[0];
  }

  /**
   * The rooms an upgrade URL asks for: every non-blank `?roomId=`, then the
   * comma-separated `?roomIds=`, or `default` when it names none.
   *
   * On the base class because admission reads them on both engines, before
   * the engine-specific connection code does.
   */
  protected extractRoomIds(url: URL): string[] {
    const roomIds: string[] = [];

    // Every `?roomId=`, verbatim, but never a blank one: `?roomId=` asked
    // `canJoin` about "" and joined a room literally named "" on Node, while
    // the Cloudflare entry routed the socket to `default`.
    roomIds.push(
      ...url.searchParams.getAll("roomId").filter((id) => id.trim() !== ""),
    );

    // Check for roomIds parameter (comma-separated)
    const roomIdsParam = url.searchParams.get("roomIds");
    if (roomIdsParam) {
      roomIds.push(
        ...roomIdsParam
          .split(",")
          .map((id) => id.trim())
          .filter((id) => id.length > 0),
      );
    }

    // Default room if none specified
    if (roomIds.length === 0) {
      roomIds.push("default");
    }

    return roomIds;
  }

  /**
   * Run an endpoint's `use` middlewares on the upgrade request.
   *
   * The handshake stands in for the HTTP request (`alepha.http.request`),
   * which is where `$secure` looks for a credential and where it leaves the
   * user it resolved. A 401 or 403 from a middleware refuses the upgrade with
   * that status; anything else propagates, and the caller answers 503.
   */
  protected async admitThrough(
    use: readonly Middleware[],
    handshake: WebSocketHandshake,
  ): Promise<WebSocketAdmissionResult> {
    this.convertProtocolToken(handshake);
    await this.convertSessionCookie(handshake);
    const request: { url: string; headers: Record<string, any>; user?: any } = {
      url: handshake.url,
      headers: handshake.headers,
    };
    try {
      await this.alepha.context.run(
        () => {
          this.alepha.store.set("alepha.http.request", request as any, {
            skipEvents: true,
          });
          return new PipelineHandler(async () => true, use).run();
        },
        handshake.signal ? { signal: handshake.signal } : {},
      );
    } catch (error) {
      if (
        error instanceof HttpError &&
        (error.status === 401 || error.status === 403)
      ) {
        return { accepted: false, status: error.status };
      }
      throw error;
    }
    return { accepted: true, userId: request.user?.id };
  }

  /**
   * Refuse an endpoint that declares both ways in.
   *
   * `authorize` decides on its own and `secure` asks the realm; one endpoint
   * with both would have to pick silently, and whichever it picked would be
   * a surprise to the author of the other. Refused where the endpoint is
   * registered, so the mistake fails the boot rather than the first client.
   */
  protected assertAdmissionOptions(
    options: WebSocketAdmissionOptions,
    path: string,
  ): void {
    const guarded = options.use?.some(
      (it: Middleware) => it[OPTIONS]?.meta?.[MIDDLEWARE_PROTECTED] === "true",
    );
    if (options.authorize && (options.secure || guarded)) {
      throw new AlephaError(
        `WebSocket endpoint ${path} declares both authorize and $secure. ` +
          "An endpoint has one way in: authorize decides the handshake itself, " +
          "$secure asks alepha/security. Keep one.",
      );
    }
    if (options.authorize && options.canJoin) {
      throw new AlephaError(
        `WebSocket endpoint ${path} declares both authorize and canJoin. ` +
          "authorize already names the room a credential lands in; canJoin " +
          "checks the room a signed-in user asks for. Keep one.",
      );
    }
  }
}
