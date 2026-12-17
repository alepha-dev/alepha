import type { Infer, Middleware, RuntimeRuleOverrides } from "alepha";

import type { ChannelPrimitive, TWSObject } from "../primitives/$channel.ts";

/**
 * WebSocket connection interface
 */
export interface WebSocketConnection {
  /**
   * Unique connection ID
   */
  id: string;

  /**
   * User ID (if authenticated and security module is used)
   */
  userId?: string;

  /**
   * Channel path this connection belongs to
   */
  channelPath: string;

  /**
   * Room IDs that this connection is currently in
   */
  roomIds: string[];

  /**
   * Send a message to this connection
   */
  send(message: any): Promise<void>;

  /**
   * Close this connection
   */
  close(code?: number, reason?: string): Promise<void>;

  /**
   * Connection state
   */
  readyState: WebSocketState;
}

/**
 * WebSocket state enum
 */
export enum WebSocketState {
  CONNECTING = 0,
  OPEN = 1,
  CLOSING = 2,
  CLOSED = 3,
}

/**
 * What a handshake carries, as the admission decision sees it: the upgrade
 * URL and the two headers a credential can travel in.
 *
 * Browsers cannot set an `Authorization` header on an upgrade, which is why
 * `cookie` is here; a machine client can, which is why `authorization` is.
 */
export interface WebSocketHandshake {
  url: string;
  headers: Record<string, string | undefined>;
  /**
   * The address the client connects from, when the engine knows it: the
   * socket's remote address on Node, `cf-connecting-ip` (which Cloudflare
   * overwrites rather than appends) on Cloudflare. Behind another proxy on
   * Node it is that proxy's address. Informational: never a credential.
   */
  ip?: string;
  /**
   * Aborted when the socket closes while it is being admitted. The admission
   * middlewares run under it, so what they call stops with it (#E85).
   */
  signal?: AbortSignal;
}

/**
 * What an {@link WebSocketAuthorize} hook answers when it lets a handshake
 * through.
 *
 * `roomId` is the room the CREDENTIAL names, and it replaces whatever the
 * URL asked for. `userId` is optional on purpose: a connection may be
 * authorized and belong to no user at all, which is exactly the shape a
 * machine credential wants, since a user id here is what `emit({ userId })`
 * and `maxConnectionsPerUser` count against.
 */
export interface WebSocketAdmission {
  userId?: string;
  roomId?: string;
}

/**
 * The pre-accept hook for an endpoint whose credential names a machine
 * rather than a person.
 *
 * Runs before any socket exists, on Node and in the generated Cloudflare
 * worker entry alike. `undefined` refuses the handshake with a 401. A throw
 * is not a refusal: it propagates and the caller answers 503, because an
 * outage in whatever the hook consults is not a revocation, and a
 * well-behaved machine client stops retrying on a 401.
 *
 * Never routed through `alepha/security`, so the credential is not a session
 * and grants nothing on any HTTP endpoint. That is the property the hook
 * exists for: the only other pre-accept seam, `resolveUserId`, runs the
 * realm's resolvers, and a principal there is a credential everywhere.
 */
export type WebSocketAuthorize = (
  handshake: WebSocketHandshake,
) => Promise<WebSocketAdmission | undefined> | WebSocketAdmission | undefined;

/**
 * The admission options an endpoint may declare. `authorize` decides on its
 * own; `use` (a `$websocket`) or `secure` (a `$room`) asks the realm, and
 * declaring one of those together with `authorize` is refused.
 */
export interface WebSocketAdmissionOptions {
  authorize?: WebSocketAuthorize;
  secure?: boolean;
  use?: readonly Middleware[];
  canJoin?: WebSocketCanJoin;
}

/**
 * The room check of an endpoint whose connections belong to people.
 *
 * Runs on the session path only (`use` or `secure`), after the user is
 * resolved, once for every room the upgrade URL names, on Node and in the
 * generated Cloudflare worker entry alike. `false` refuses the handshake
 * with a 403. A throw propagates, and the caller answers 503.
 *
 * `secure` alone says a user is signed in, never which rooms are theirs: a
 * room id is the client's choice, so a private room needs this check too.
 * Declaring it together with `authorize` is refused at registration, since
 * `authorize` names the room itself.
 */
export type WebSocketCanJoin = (params: {
  /**
   * The user the session resolved, or `undefined` on an endpoint that lets
   * anonymous connections in.
   */
  userId?: string;
  /**
   * One room the URL asks for (`default` when it names none).
   */
  roomId: string;
  handshake: WebSocketHandshake;
}) => Promise<boolean> | boolean;

/**
 * What {@link WebSocketServerProvider.admit} decides. A `roomId` is present
 * only when an `authorize` hook named one; the caller keeps the URL's rooms
 * otherwise.
 */
export type WebSocketAdmissionResult =
  | {
      accepted: false;
      /**
       * 403 when a middleware refused an authenticated caller (a missing
       * role or permission), 401 otherwise.
       */
      status?: 401 | 403;
    }
  | { accepted: true; userId?: string; roomId?: string };

/**
 * WebSocket endpoint configuration (server-side)
 */
export interface WebSocketPrimitiveOptions<
  TClient extends TWSObject,
  TServer extends TWSObject,
> {
  /**
   * Channel definition with schema and path
   */
  channel: ChannelPrimitive<TClient, TServer>;

  /**
   * Handler for incoming messages from clients
   */
  handler: WebSocketHandler<TClient, TServer>;

  /**
   * This endpoint's exceptions to the runtime rules, by rule: a wider limit,
   * or the rule turned off, each with the reason it is needed. Each message
   * is a unit of its own, judged with these.
   */
  rules?: RuntimeRuleOverrides;

  /**
   * Optional connection handler (called when a client connects)
   */
  onConnect?: (params: {
    /**
     * Unique connection ID of the client
     */
    connectionId: string;

    /**
     * User ID of the connected client (if authenticated and security module is used)
     */
    userId?: string;

    /**
     * Room IDs that the client is connecting to
     */
    roomIds: string[];
  }) => Promise<void> | void;

  /**
   * Optional disconnection handler (called when a client disconnects)
   */
  onDisconnect?: (params: {
    /**
     * Unique connection ID of the client
     */
    connectionId: string;

    /**
     * User ID of the connected client (if authenticated and security module is used)
     */
    userId?: string;

    /**
     * Room IDs that the client was connected to
     */
    roomIds: string[];
  }) => Promise<void> | void;

  /**
   * Middlewares run on the upgrade request, before any socket exists.
   *
   * `use: [$secure()]` requires a signed-in user, and `$secure`'s roles and
   * permissions apply to a socket as they do to an action. A refusal
   * answers the handshake 401 (no user) or 403 (a user without the right),
   * and the connection's `userId` is the user the middleware resolved.
   * Exclusive with `authorize`, when one of the middlewares is `$secure`.
   */
  use?: readonly Middleware[];

  /**
   * Decide the handshake yourself, and name the room it lands in.
   *
   * For a credential that names a machine rather than a person. See
   * {@link WebSocketAuthorize} for the contract; declaring it together with
   * `use: [$secure()]` is refused at registration, since an endpoint has one
   * way in.
   */
  authorize?: WebSocketAuthorize;

  /**
   * Decide, once the session is known, whether the user may join the room
   * the URL asks for. See {@link WebSocketCanJoin}.
   */
  canJoin?: WebSocketCanJoin;

  /**
   * Limit number of connections per user (if authenticated)
   *
   * What it counts differs by engine: per endpoint on Node, which holds
   * every connection, and per ROOM on Cloudflare, where a Durable Object is
   * one room and knows only its own sockets. Both refuse the same way,
   * closing with code 1008 and "Max connections per user exceeded".
   */
  maxConnectionsPerUser?: number;
}

/**
 * WebSocket message handler
 */
export type WebSocketHandler<
  TClient extends TWSObject,
  TServer extends TWSObject,
> = (
  context: WebSocketHandlerContext<TClient, TServer>,
) => Promise<void> | void;

/**
 * WebSocket handler context
 */
export interface WebSocketHandlerContext<
  TClient extends TWSObject,
  TServer extends TWSObject,
> {
  /**
   * Unique connection ID of the client
   */
  connectionId: string;

  /**
   * User ID of the connected client (if authenticated and security module is used)
   */
  userId?: string;

  /**
   * Room ID that the client sent the message from
   */
  roomId: string;

  /**
   * The parsed and validated message from the client
   */
  message: Infer<TServer>;

  /**
   * Reply function tailored to current context (connectionId, roomId)
   */
  reply: (options: {
    /**
     * Message to send
     */
    message: Infer<TClient>;

    /**
     * Optional: specify room ID to send to (defaults to sender's room ID)
     */
    roomId?: string;

    /**
     * Optional: exclude the sender connection from receiving the message
     * Will populate exceptConnectionIds with sender connection ID behind the scenes
     */
    exceptSelf?: boolean;

    /**
     * Optional: exclude specific connection IDs from receiving the message
     */
    exceptConnectionIds?: string[];

    /**
     * Optional: exclude specific user IDs from receiving the message
     * Requires alepha/security integration
     */
    exceptUserIds?: string[];
  }) => Promise<void>;
}

/**
 * Emit options for sending messages from the server
 */
export interface EmitOptions<TClient extends TWSObject> {
  /**
   * Message to send to clients
   */
  message: Infer<TClient>;

  /**
   * Room ID to send the message to
   */
  roomId?: string;

  /**
   * Room IDs to send the message to
   */
  roomIds?: string[];

  /**
   * User ID to send the message to (if authenticated)
   */
  userId?: string;

  /**
   * User IDs to send the message to (if authenticated)
   */
  userIds?: string[];

  /**
   * Connection ID to send the message to
   */
  connectionId?: string;

  /**
   * Connection IDs to send the message to
   */
  connectionIds?: string[];

  /**
   * Optional: exclude specific connection IDs from receiving the message
   */
  exceptConnectionIds?: string[];

  /**
   * Optional: exclude specific user IDs from receiving the message
   * Requires alepha/security integration
   */
  exceptUserIds?: string[];
}
