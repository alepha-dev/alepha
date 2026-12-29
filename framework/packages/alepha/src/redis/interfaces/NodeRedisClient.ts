import type { SubscribeCallback } from "../providers/RedisSubscriberProvider.ts";

/**
 * The Redis client of the Node.js runtime, as far as `alepha/redis` uses it.
 *
 * The client library ships inside `alepha` and is not installed beside it, so
 * a published declaration cannot name its types. Strings come back as
 * `Buffer`. A command this interface does not list goes through
 * {@link NodeRedisClient.sendCommand}.
 */
export interface NodeRedisClient {
  /**
   * Connected, and accepting commands.
   */
  readonly isReady: boolean;
  /**
   * The socket is open, or being reopened.
   */
  readonly isOpen: boolean;
  connect(): Promise<unknown>;
  close(): Promise<unknown>;
  on(event: "error", listener: (error: Error) => void): unknown;
  on(
    event: "connect" | "ready" | "reconnecting" | "end",
    listener: () => void,
  ): unknown;

  /**
   * Send any command, its name first: `["HSET", "user:1", "name", "Ada"]`.
   */
  sendCommand(args: ReadonlyArray<string | Buffer>): Promise<unknown>;

  get(key: string): Promise<Buffer | null>;
  set(
    key: string,
    value: string | Buffer,
    options?: NodeRedisSetOptions,
  ): Promise<Buffer | string | null>;
  exists(key: string): Promise<number>;
  unlink(keys: string[]): Promise<number>;
  scan(
    cursor: string,
    options?: { MATCH?: string; COUNT?: number },
  ): Promise<{ cursor: string | Buffer; keys: Array<string | Buffer> }>;
  INCRBY(key: string, increment: number): Promise<number>;
  eval(
    script: string,
    options?: { keys?: string[]; arguments?: string[] },
  ): Promise<unknown>;

  LPUSH(key: string, element: string): Promise<number>;
  RPOP(key: string): Promise<Buffer | null>;
  ZADD(key: string, member: { score: number; value: string }): Promise<number>;
  ZRANGEBYSCORE(
    key: string,
    min: number,
    max: number,
    options?: { LIMIT?: { offset: number; count: number } },
  ): Promise<Buffer[]>;
  ZREM(key: string, member: string): Promise<number>;

  publish(channel: string, message: string): Promise<number>;
  subscribe(channel: string, listener: SubscribeCallback): Promise<void>;
  unsubscribe(channel?: string, listener?: SubscribeCallback): Promise<void>;
  pSubscribe(pattern: string, listener: SubscribeCallback): Promise<void>;
  pUnsubscribe(pattern?: string, listener?: SubscribeCallback): Promise<void>;
}

export interface NodeRedisSetOptions {
  EX?: number;
  PX?: number;
  EXAT?: number;
  PXAT?: number;
  KEEPTTL?: boolean;
  NX?: boolean;
  XX?: boolean;
  GET?: boolean;
}

/**
 * The connection options `NodeRedisProvider.duplicate` takes. The URL is
 * always the provider's own.
 */
export interface NodeRedisClientOptions {
  username?: string;
  password?: string;
  /**
   * The name the connection shows in `CLIENT LIST`.
   */
  name?: string;
  database?: number;
  /**
   * Prepended to every key sent. A key Redis returns keeps it.
   */
  keyPrefix?: string;
  commandsQueueMaxLength?: number;
  /**
   * Refuse a command while reconnecting, instead of queueing it.
   */
  disableOfflineQueue?: boolean;
  readonly?: boolean;
  /**
   * Send a `PING` every so many milliseconds.
   */
  pingInterval?: number;
  socket?: NodeRedisSocketOptions;
}

/**
 * `tls: true` speaks TLS, as a `rediss://` URL already does.
 */
export type NodeRedisSocketOptions = NodeRedisSocketCommonOptions &
  ({ tls?: false } | ({ tls: true } & NodeRedisTlsOptions));

export interface NodeRedisTlsOptions {
  ca?: string | Buffer | Array<string | Buffer>;
  cert?: string | Buffer;
  key?: string | Buffer;
  servername?: string;
  rejectUnauthorized?: boolean;
}

export interface NodeRedisSocketCommonOptions {
  host?: string;
  port?: number;
  /**
   * Milliseconds.
   */
  connectTimeout?: number;
  /**
   * Milliseconds without traffic before the socket is closed.
   */
  socketTimeout?: number;
  /**
   * Milliseconds to wait before reconnecting, or `false` to give up.
   */
  reconnectStrategy?:
    | false
    | number
    | ((retries: number, cause: Error) => false | number | Error);
}
