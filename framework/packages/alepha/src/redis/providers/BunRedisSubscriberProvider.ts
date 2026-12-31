import { $hook, $inject, Alepha, AlephaError } from "alepha";
import { $logger } from "alepha/logger";

import type { NodeRedisClient } from "../interfaces/NodeRedisClient.ts";
import { BunRedisProvider } from "./BunRedisProvider.ts";
import {
  RedisSubscriberProvider,
  type SubscribeCallback,
} from "./RedisSubscriberProvider.ts";

/**
 * Bun Redis subscriber provider for pub/sub operations.
 *
 * This provider creates a dedicated Redis connection for subscriptions,
 * as Redis requires separate connections for pub/sub operations.
 *
 * @example
 * ```ts
 * const subscriber = alepha.inject(RedisSubscriberProvider);
 * await subscriber.subscribe("channel", (message, channel) => {
 *   console.log(`Received: ${message} on ${channel}`);
 * });
 * ```
 */
export class BunRedisSubscriberProvider extends RedisSubscriberProvider {
  protected readonly log = $logger();
  protected readonly alepha = $inject(Alepha);
  protected readonly redisProvider = $inject(BunRedisProvider);
  protected client?: Bun.RedisClient;
  protected patternClient?: NodeRedisClient;
  protected patternConnection?: Promise<NodeRedisClient>;
  /** Counts the closes: a connection opened before the last one is dropped. */
  protected patternEpoch = 0;

  /**
   * The listener handed to Bun for each callback, by channel. `subscribe`
   * wraps the callback to normalize the message, so removing one callback
   * means finding the wrapper Bun knows.
   */
  protected readonly listeners = new Map<
    string,
    Map<SubscribeCallback, Bun.RedisClient.StringPubSubListener>
  >();

  public get subscriber(): Bun.RedisClient {
    if (!this.client?.connected) {
      throw new AlephaError("Redis subscriber client is not ready");
    }

    return this.client;
  }

  public override get isReady(): boolean {
    return this.client?.connected ?? false;
  }

  protected readonly start = $hook({
    on: "start",
    handler: () => this.connect(),
  });

  protected readonly stop = $hook({
    on: "stop",
    handler: () => this.close(),
  });

  /**
   * Connect to the Redis server for subscriptions.
   */
  public override async connect(): Promise<void> {
    this.log.debug("Connecting subscriber...");
    this.client = await this.redisProvider.duplicate();
    this.log.info("Subscriber connection OK");
  }

  /**
   * Close the subscriber connection.
   */
  public override async close(): Promise<void> {
    await this.closePatterns();
    if (this.client) {
      this.log.debug("Closing subscriber connection...");
      this.client.onclose = null;
      this.client.close();
      this.client = undefined;
      this.listeners.clear();
      this.log.info("Subscriber connection closed");
    }
  }

  public override async subscribe(
    channel: string,
    callback: SubscribeCallback,
  ): Promise<void> {
    const subscriber = this.subscriber;
    const listener: Bun.RedisClient.StringPubSubListener = (message, ch) => {
      // Bun's callback provides Buffer or string, normalize to string
      const msg =
        typeof message === "object" && message !== null
          ? Buffer.from(message as Uint8Array).toString()
          : String(message);
      callback(msg, ch);
    };

    let listeners = this.listeners.get(channel);
    if (!listeners) {
      listeners = new Map();
      this.listeners.set(channel, listeners);
    }
    // The same callback subscribed twice to one channel is one listener.
    if (listeners.has(callback)) {
      return;
    }
    listeners.set(callback, listener);

    try {
      await subscriber.subscribe(channel, listener);
    } catch (error) {
      // Not subscribed: forget the listener, or a later subscribe of this
      // callback would take it for done.
      this.forget(channel, callback);
      throw error;
    }
  }

  public override async unsubscribe(
    channel: string,
    callback?: SubscribeCallback,
  ): Promise<void> {
    // Read first: the getter throws when the client is not connected, as on
    // Node, so the caller knows to try again, and nothing is forgotten then.
    const subscriber = this.subscriber;

    // Nothing subscribed here: Bun refuses an UNSUBSCRIBE outside
    // subscriber mode, which is where the last removal leaves the client.
    const listeners = this.listeners.get(channel);
    if (!listeners) {
      return;
    }

    if (!callback) {
      this.listeners.delete(channel);
      try {
        await subscriber.unsubscribe(channel);
      } catch (error) {
        this.listeners.set(channel, listeners);
        throw error;
      }
      return;
    }

    const listener = listeners.get(callback);
    if (!listener) {
      return;
    }

    this.forget(channel, callback);
    try {
      await subscriber.unsubscribe(channel, listener);
    } catch (error) {
      // Not removed: keep the listener, so the removal can be tried again.
      let current = this.listeners.get(channel);
      if (!current) {
        current = new Map();
        this.listeners.set(channel, current);
      }
      current.set(callback, listener);
      throw error;
    }
  }

  /**
   * Drop a callback's listener from the map, and the channel's entry with
   * its last one.
   */
  protected forget(channel: string, callback: SubscribeCallback): void {
    const listeners = this.listeners.get(channel);
    if (!listeners) {
      return;
    }

    listeners.delete(callback);
    if (listeners.size === 0) {
      this.listeners.delete(channel);
    }
  }

  /**
   * Patterns go through a connection of their own, on `@redis/client`: Bun's
   * client takes no listener for a pattern (#Q6736). It is opened by the
   * first pattern, so an app without one holds no third connection.
   */
  public override async pSubscribe(
    pattern: string,
    callback: SubscribeCallback,
  ): Promise<void> {
    // Refused before `start` and after `stop`, like `subscribe`.
    void this.subscriber;
    const client = await this.connectPatterns();
    await client.pSubscribe(pattern, callback);
  }

  public override async pUnsubscribe(
    pattern: string,
    callback?: SubscribeCallback,
  ): Promise<void> {
    // Refused when not connected, like `unsubscribe`.
    void this.subscriber;
    const client = this.patternClient;
    if (!client) {
      return;
    }
    if (!client.isReady) {
      throw new AlephaError("Redis subscriber client is not ready");
    }

    await client.pUnsubscribe(pattern, callback);
  }

  /**
   * The pattern connection, opened once however many patterns ask for it at
   * the same time.
   */
  protected connectPatterns(): Promise<NodeRedisClient> {
    if (!this.patternConnection) {
      const epoch = this.patternEpoch;
      this.patternConnection = this.openPatterns(epoch).catch((error) => {
        // A later pattern opens it again.
        if (this.patternEpoch === epoch) {
          this.patternConnection = undefined;
          this.patternClient = undefined;
        }
        throw error;
      });
    }
    return this.patternConnection;
  }

  protected async openPatterns(epoch: number): Promise<NodeRedisClient> {
    this.log.debug("Connecting pattern subscriber...");
    const client = await this.redisProvider.createPatternClient();
    // Closed in the meantime: connecting now would outlive the app.
    if (this.patternEpoch !== epoch) {
      throw new AlephaError("Redis subscriber client is not ready");
    }
    this.patternClient = client;
    await client.connect();
    this.log.info("Pattern subscriber connection OK");
    return client;
  }

  protected async closePatterns(): Promise<void> {
    const client = this.patternClient;
    this.patternEpoch++;
    this.patternClient = undefined;
    this.patternConnection = undefined;
    // `isOpen`, not `isReady`: one that is reconnecting must be closed too.
    if (client?.isOpen) {
      await client.close();
    }
  }
}
