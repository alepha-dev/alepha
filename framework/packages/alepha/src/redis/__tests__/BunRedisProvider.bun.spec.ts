import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import { randomUUID } from "node:crypto";

import { $hook, Alepha, AlephaError } from "alepha";
import type {} from "alepha/logger";

import { BunRedisProvider } from "../providers/BunRedisProvider.ts";
import { BunRedisSubscriberProvider } from "../providers/BunRedisSubscriberProvider.ts";
import { RedisProvider } from "../providers/RedisProvider.ts";
import { RedisSubscriberProvider } from "../providers/RedisSubscriberProvider.ts";

/**
 * Resolves once `condition` holds, and throws after two seconds: `bun:test`
 * has no `expect.poll`.
 */
const until = async (condition: () => boolean): Promise<void> => {
  for (let i = 0; i < 400; i++) {
    if (condition()) {
      return;
    }
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new AlephaError("Condition not met within 2 seconds");
};

/**
 * The message a promise rejects with, or undefined if it resolves.
 */
const rejection = (promise: Promise<unknown>): Promise<string | undefined> =>
  promise.then(
    () => undefined,
    (error: unknown) => (error instanceof Error ? error.message : "rejected"),
  );

// -------------------------------------------------------------------------------------------------------------------

describe("BunRedisProvider", () => {
  let alepha: Alepha;
  let redis: RedisProvider;

  beforeAll(async () => {
    alepha = Alepha.create({
      env: { REDIS_URL: "redis://localhost:16379" },
    })
      .with({ provide: RedisProvider, use: BunRedisProvider })
      .with({
        provide: RedisSubscriberProvider,
        use: BunRedisSubscriberProvider,
      });

    redis = alepha.inject(RedisProvider);
    alepha.inject(RedisSubscriberProvider);

    await alepha.start();
  });

  afterAll(async () => {
    await alepha?.stop().catch(() => {});
  });

  it("should report isReady after connect", () => {
    expect(redis.isReady).toBe(true);
  });

  it("should set and get values", async () => {
    const key = `test:bun:${randomUUID()}`;
    const value = randomUUID();

    await redis.set(key, value);
    const result = await redis.get(key);

    expect(result?.toString()).toBe(value);

    // cleanup
    await redis.del([key]);
  });

  it("should return undefined for missing keys", async () => {
    const result = await redis.get(`test:bun:nonexistent:${randomUUID()}`);
    expect(result).toBeUndefined();
  });

  it("should check key existence with has()", async () => {
    const key = `test:bun:has:${randomUUID()}`;

    expect(await redis.has(key)).toBe(false);

    await redis.set(key, "value");
    expect(await redis.has(key)).toBe(true);

    await redis.del([key]);
  });

  it("should delete keys", async () => {
    const key = `test:bun:del:${randomUUID()}`;

    await redis.set(key, "value");
    expect(await redis.has(key)).toBe(true);

    await redis.del([key]);
    expect(await redis.has(key)).toBe(false);
  });

  it("should handle empty del gracefully", async () => {
    await redis.del([]);
  });

  it("should list keys by pattern", async () => {
    const prefix = `test:bun:keys:${randomUUID()}`;
    await redis.set(`${prefix}:a`, "1");
    await redis.set(`${prefix}:b`, "2");

    const keys = await redis.keys(`${prefix}:*`);
    expect(keys).toHaveLength(2);
    expect(keys.sort()).toEqual([`${prefix}:a`, `${prefix}:b`]);

    await redis.del(keys);
  });

  it("should increment values atomically", async () => {
    const key = `test:bun:incr:${randomUUID()}`;

    const val1 = await redis.incr(key, 1);
    expect(val1).toBe(1);

    const val2 = await redis.incr(key, 5);
    expect(val2).toBe(6);

    const val3 = await redis.incr(key, -2);
    expect(val3).toBe(4);

    await redis.del([key]);
  });

  it("should run a Lua script atomically", async () => {
    const key = `test:bun:eval:${randomUUID()}`;
    await redis.set(key, "mine");

    const script = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("DEL", KEYS[1])
end
return 0
`;

    expect(Number(await redis.eval(script, [key], ["theirs"]))).toBe(0);
    expect((await redis.get(key))?.toString()).toBe("mine");

    expect(Number(await redis.eval(script, [key], ["mine"]))).toBe(1);
    expect(await redis.get(key)).toBeUndefined();
  });

  describe("incr with a ttl (fixed window)", () => {
    const pttl = async (key: string) =>
      Number(await redis.eval(`return redis.call("PTTL", KEYS[1])`, [key], []));
    // Stands for time passing: what is left of the window is now `ms`.
    const shorten = async (key: string, ms: number) =>
      redis.eval(
        `return redis.call("PEXPIRE", KEYS[1], ARGV[1])`,
        [key],
        [String(ms)],
      );

    it("should arm the expiry when the counter is created", async () => {
      const key = `test:bun:incr:${randomUUID()}`;

      expect(await redis.incr(key, 1, 60_000)).toBe(1);

      const left = await pttl(key);
      expect(left).toBeGreaterThan(50_000);
      expect(left).toBeLessThanOrEqual(60_000);

      await redis.del([key]);
    });

    it("should not extend the window when the counter comes back to its first value", async () => {
      const key = `test:bun:incr:${randomUUID()}`;

      expect(await redis.incr(key, 1, 60_000)).toBe(1);
      await shorten(key, 5_000);

      expect(await redis.incr(key, -1, 60_000)).toBe(0);
      expect(await redis.incr(key, 1, 60_000)).toBe(1);

      expect(await pttl(key)).toBeLessThanOrEqual(5_000);

      await redis.del([key]);
    });

    it("should arm the expiry of a counter that exists without one", async () => {
      const key = `test:bun:incr:${randomUUID()}`;

      expect(await redis.incr(key, 1)).toBe(1);
      expect(await pttl(key)).toBe(-1);

      expect(await redis.incr(key, 1, 60_000)).toBe(2);

      const left = await pttl(key);
      expect(left).toBeGreaterThan(50_000);
      expect(left).toBeLessThanOrEqual(60_000);

      await redis.del([key]);
    });

    it("should not extend the window on an increment of zero", async () => {
      const key = `test:bun:incr:${randomUUID()}`;

      expect(await redis.incr(key, 0, 60_000)).toBe(0);
      await shorten(key, 5_000);

      expect(await redis.incr(key, 0, 60_000)).toBe(0);

      expect(await pttl(key)).toBeLessThanOrEqual(5_000);

      await redis.del([key]);
    });
  });

  it("should support queue operations (lpush/rpop)", async () => {
    const key = `test:bun:queue:${randomUUID()}`;

    await redis.lpush(key, "first");
    await redis.lpush(key, "second");
    await redis.lpush(key, "third");

    // rpop returns FIFO order (oldest first)
    expect(await redis.rpop(key)).toBe("first");
    expect(await redis.rpop(key)).toBe("second");
    expect(await redis.rpop(key)).toBe("third");
    expect(await redis.rpop(key)).toBeUndefined();
  });

  it("should support sorted-set operations (zadd/zrangebyscore/zrem)", async () => {
    const key = `test:bun:zset:${randomUUID()}`;

    await redis.zadd(key, 100, "later");
    await redis.zadd(key, 10, "sooner");
    await redis.zadd(key, 50, "middle");

    // Lowest score first, and the range is inclusive at both ends.
    expect(await redis.zrangebyscore(key, 0, 50, 10)).toEqual([
      "sooner",
      "middle",
    ]);
    // The limit bounds the read.
    expect(await redis.zrangebyscore(key, 0, 1000, 1)).toEqual(["sooner"]);
    // An empty range is empty, not an error.
    expect(await redis.zrangebyscore(key, 0, 1, 10)).toEqual([]);

    // ZREM reports whether THIS call removed it, which is what makes it
    // usable as a claim between two racing pollers.
    expect(await redis.zrem(key, "sooner")).toBe(1);
    expect(await redis.zrem(key, "sooner")).toBe(0);
    expect(await redis.zrangebyscore(key, 0, 1000, 10)).toEqual([
      "middle",
      "later",
    ]);

    await redis.del([key]);
  });

  it("should support set with EX option", async () => {
    const key = `test:bun:ex:${randomUUID()}`;

    await redis.set(key, "expires", { EX: 10 });
    const result = await redis.get(key);
    expect(result?.toString()).toBe("expires");

    await redis.del([key]);
  });

  it("should round-trip binary values with SET options intact", async () => {
    const key = `test:bun:binary:${randomUUID()}`;

    // Bytes ≥ 0x80: the shape of every compressed / Uint8Array / non-ASCII
    // cache value. RedisCacheProvider always passes a PX expiration, so this
    // exact combination is the cache hot path on Bun.
    const binary = Buffer.from([0x00, 0x7f, 0x80, 0xc3, 0xff, 0xf0]);

    await redis.set(key, binary, {
      expiration: { type: "PX", value: 60_000 },
    });

    const result = await redis.get(key);
    expect(result?.length).toBe(binary.length);
    expect(Buffer.compare(result!, binary)).toBe(0);

    await redis.del([key]);
  });

  it("should round-trip non-ASCII text with EX option intact", async () => {
    const key = `test:bun:utf8:${randomUUID()}`;

    await redis.set(key, "héllo wörld, émojis: 🚀", { EX: 10 });
    const result = await redis.get(key);
    expect(result?.toString("utf-8")).toBe("héllo wörld, émojis: 🚀");

    await redis.del([key]);
  });
});

// -------------------------------------------------------------------------------------------------------------------

describe("BunRedisSubscriberProvider", () => {
  let alepha: Alepha;
  let redis: RedisProvider;
  let sub: RedisSubscriberProvider;

  beforeAll(async () => {
    alepha = Alepha.create({
      env: { REDIS_URL: "redis://localhost:16379" },
    })
      .with({ provide: RedisProvider, use: BunRedisProvider })
      .with({
        provide: RedisSubscriberProvider,
        use: BunRedisSubscriberProvider,
      });

    redis = alepha.inject(RedisProvider);
    sub = alepha.inject(RedisSubscriberProvider);

    await alepha.start();
  });

  afterAll(async () => {
    await alepha?.stop().catch(() => {});
  });

  it("should report isReady after connect", () => {
    expect(sub.isReady).toBe(true);
  });

  it("should support pub/sub messaging", async () => {
    const channel = `test:bun:pubsub:${randomUUID()}`;
    const received: string[] = [];

    await sub.subscribe(channel, (message: string) => {
      received.push(message);
    });

    // Small delay for subscription to register
    await new Promise((r) => setTimeout(r, 50));

    await redis.publish(channel, "hello");
    await redis.publish(channel, "world");

    // Wait for messages to arrive
    await new Promise((r) => setTimeout(r, 200));

    expect(received).toEqual(["hello", "world"]);

    await sub.unsubscribe(channel);
  });

  it("should unsubscribe from channels", async () => {
    const channel = `test:bun:unsub:${randomUUID()}`;
    const received: string[] = [];

    await sub.subscribe(channel, (message: string) => {
      received.push(message);
    });

    await new Promise((r) => setTimeout(r, 50));

    await redis.publish(channel, "before");
    await new Promise((r) => setTimeout(r, 100));

    await sub.unsubscribe(channel);
    await new Promise((r) => setTimeout(r, 50));

    await redis.publish(channel, "after");
    await new Promise((r) => setTimeout(r, 100));

    expect(received).toEqual(["before"]);
  });

  it("should remove one callback and keep the channel's other callbacks", async () => {
    const channel = `test:bun:unsub-one:${randomUUID()}`;
    const sentinelChannel = `test:bun:unsub-one:sentinel:${randomUUID()}`;
    const first: string[] = [];
    const second: string[] = [];
    const sentinel: string[] = [];
    const firstCallback = (message: string) => {
      first.push(message);
    };

    await sub.subscribe(channel, firstCallback);
    await sub.subscribe(channel, (message: string) => {
      second.push(message);
    });
    await sub.subscribe(sentinelChannel, (message: string) => {
      sentinel.push(message);
    });

    await redis.publish(channel, "both");
    await until(() => second.length === 1);
    expect(first).toEqual(["both"]);

    await sub.unsubscribe(channel, firstCallback);
    // A second removal of the same callback removes nothing else.
    await sub.unsubscribe(channel, firstCallback);

    await redis.publish(channel, "second-only");
    await until(() => second.length === 2);
    expect(first).toEqual(["both"]);
    expect(second).toEqual(["both", "second-only"]);

    await sub.unsubscribe(channel);
    // Nothing is left on the channel: a further removal does nothing.
    await sub.unsubscribe(channel);

    // One connection delivers in publish order: once the sentinel is in, a
    // message still delivered on the channel would be in too.
    await redis.publish(channel, "nobody");
    await redis.publish(sentinelChannel, "done");
    await until(() => sentinel.length === 1);
    expect(second).toEqual(["both", "second-only"]);

    await sub.unsubscribe(sentinelChannel);
  });

  describe("a subscribe or unsubscribe that fails", () => {
    /**
     * Fails every SUBSCRIBE and UNSUBSCRIBE while `broken`, as a client
     * that lost its connection does.
     */
    class FailingSubscriberProvider extends BunRedisSubscriberProvider {
      public broken = false;

      public override get subscriber(): Bun.RedisClient {
        const client = super.subscriber;
        if (!this.broken) {
          return client;
        }

        const fail = async () => {
          throw new AlephaError("connection lost");
        };
        return { subscribe: fail, unsubscribe: fail } as any;
      }
    }

    let app: Alepha;
    let failing: FailingSubscriberProvider;
    let publisher: RedisProvider;

    beforeAll(async () => {
      app = Alepha.create({
        env: { REDIS_URL: "redis://localhost:16379" },
      })
        .with({ provide: RedisProvider, use: BunRedisProvider })
        .with({
          provide: RedisSubscriberProvider,
          use: FailingSubscriberProvider,
        });

      publisher = app.inject(RedisProvider);
      failing = app.inject(FailingSubscriberProvider);

      await app.start();
    });

    afterAll(async () => {
      await app?.stop().catch(() => {});
    });

    it("should subscribe a callback whose first subscribe failed", async () => {
      const channel = `test:bun:retry-sub:${randomUUID()}`;
      const received: string[] = [];
      const callback = (message: string) => {
        received.push(message);
      };

      failing.broken = true;
      expect(await rejection(failing.subscribe(channel, callback))).toBe(
        "connection lost",
      );

      failing.broken = false;
      await failing.subscribe(channel, callback);

      await publisher.publish(channel, "hello");
      await until(() => received.length === 1);
      expect(received).toEqual(["hello"]);

      await failing.unsubscribe(channel);
    });

    it("should remove a callback whose first removal failed", async () => {
      const channel = `test:bun:retry-unsub:${randomUUID()}`;
      const received: string[] = [];
      const other: string[] = [];
      const callback = (message: string) => {
        received.push(message);
      };

      await failing.subscribe(channel, callback);
      await failing.subscribe(channel, (message: string) => {
        other.push(message);
      });

      failing.broken = true;
      expect(await rejection(failing.unsubscribe(channel, callback))).toBe(
        "connection lost",
      );

      failing.broken = false;
      await failing.unsubscribe(channel, callback);

      await publisher.publish(channel, "after");
      await until(() => other.length === 1);
      expect(received).toEqual([]);

      failing.broken = true;
      expect(await rejection(failing.unsubscribe(channel))).toBe(
        "connection lost",
      );

      failing.broken = false;
      await failing.unsubscribe(channel);

      // The channel is gone: this publish reaches nobody, and the one on a
      // fresh subscription comes after it.
      await publisher.publish(channel, "nobody");
      const fresh: string[] = [];
      await failing.subscribe(channel, (message: string) => {
        fresh.push(message);
      });
      await publisher.publish(channel, "fresh");
      await until(() => fresh.length === 1);
      expect(other).toEqual(["after"]);
      expect(fresh).toEqual(["fresh"]);

      await failing.unsubscribe(channel);
    });
  });

  it("should clean up connections on stop", async () => {
    const fresh = Alepha.create({
      env: { REDIS_URL: "redis://localhost:16379" },
    })
      .with({ provide: RedisProvider, use: BunRedisProvider })
      .with({
        provide: RedisSubscriberProvider,
        use: BunRedisSubscriberProvider,
      });

    const freshRedis = fresh.inject(RedisProvider);
    const freshSub = fresh.inject(RedisSubscriberProvider);

    await fresh.start();
    expect(freshRedis.isReady).toBe(true);
    expect(freshSub.isReady).toBe(true);

    await fresh.stop();
  });
});

/**
 * Self-contained RESP3 loopback server for testing BunRedisProvider close
 * and graceful shutdown behavior without requiring an external Redis server.
 */
const startFakeRespServer = () => {
  const sockets = new Set<{ end: () => void }>();
  const server = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open(socket) {
        sockets.add(socket);
      },
      data(socket, data) {
        const text = Buffer.from(data).toString();
        if (text.includes("HELLO")) {
          socket.write("%1\r\n+proto\r\n:3\r\n");
        } else if (text.includes("PING")) {
          socket.write("+PONG\r\n");
        } else {
          socket.write("+OK\r\n");
        }
      },
      close(socket) {
        sockets.delete(socket);
      },
    },
  });
  return {
    url: `redis://127.0.0.1:${server.port}`,
    dropAll() {
      for (const socket of sockets) {
        socket.end();
      }
      sockets.clear();
    },
    stop() {
      this.dropAll();
      server.stop(true);
    },
  };
};

describe("BunRedisProvider graceful close (#Q5540)", () => {
  it("logs no error on alepha.stop() for publisher and subscriber", async () => {
    const fake = startFakeRespServer();
    try {
      const app = Alepha.create({
        env: { REDIS_URL: fake.url, LOG_LEVEL: "silent" },
      })
        .with({ provide: RedisProvider, use: BunRedisProvider })
        .with({
          provide: RedisSubscriberProvider,
          use: BunRedisSubscriberProvider,
        });

      const errors: string[] = [];
      app.events.on("log:entry", ({ entry }) => {
        if (entry.level === "ERROR") {
          errors.push(entry.message);
        }
      });

      const redis = app.inject(RedisProvider);
      const sub = app.inject(RedisSubscriberProvider);

      await app.start();
      expect(redis.isReady).toBe(true);
      expect(sub.isReady).toBe(true);

      await app.stop();
      await Bun.sleep(50);

      expect(errors).toEqual([]);
    } finally {
      fake.stop();
    }
  });

  it("logs no error on explicit close() while alepha is still started", async () => {
    const fake = startFakeRespServer();
    try {
      const app = Alepha.create({
        env: { REDIS_URL: fake.url, LOG_LEVEL: "silent" },
      })
        .with({ provide: RedisProvider, use: BunRedisProvider })
        .with({
          provide: RedisSubscriberProvider,
          use: BunRedisSubscriberProvider,
        });

      const errors: string[] = [];
      app.events.on("log:entry", ({ entry }) => {
        if (entry.level === "ERROR") {
          errors.push(entry.message);
        }
      });

      const redis = app.inject(RedisProvider);
      const sub = app.inject(RedisSubscriberProvider);

      await app.start();
      await sub.close();
      await redis.close();
      await Bun.sleep(50);

      expect(errors).toEqual([]);
      await app.stop();
    } finally {
      fake.stop();
    }
  });

  it("suppresses onclose errors during alepha.stop() via isStopping() but still logs unexpected disconnects while running", async () => {
    class InspectableBunRedisProvider extends BunRedisProvider {
      public triggerClose(error: Error): void {
        this.client?.onclose?.(error);
      }
    }

    class InspectableBunRedisSubscriberProvider extends BunRedisSubscriberProvider {
      public triggerClose(error: Error): void {
        this.client?.onclose?.(error);
      }
    }

    const fake = startFakeRespServer();
    try {
      // 1. Unexpected disconnect while running -> must still log ERROR.
      const runningApp = Alepha.create({
        env: { REDIS_URL: fake.url, LOG_LEVEL: "silent" },
      })
        .with({ provide: RedisProvider, use: InspectableBunRedisProvider })
        .with({
          provide: RedisSubscriberProvider,
          use: InspectableBunRedisSubscriberProvider,
        });

      const runningErrors: string[] = [];
      runningApp.events.on("log:entry", ({ entry }) => {
        if (entry.level === "ERROR") {
          runningErrors.push(entry.message);
        }
      });

      const runningRedis = runningApp.inject(
        RedisProvider,
      ) as InspectableBunRedisProvider;
      const runningSub = runningApp.inject(
        RedisSubscriberProvider,
      ) as InspectableBunRedisSubscriberProvider;
      await runningApp.start();

      runningRedis.triggerClose(new AlephaError("connection dropped"));
      runningSub.triggerClose(new AlephaError("connection dropped"));
      expect(runningErrors).toEqual([
        "Redis connection closed",
        "Redis duplicate connection closed",
      ]);
      await runningApp.stop();

      // 2. Disconnect firing during alepha.stop() before close() detaches
      // onclose -> suppressed by !alepha.isStopping().
      let stoppingRedis!: InspectableBunRedisProvider;
      let stoppingSub!: InspectableBunRedisSubscriberProvider;

      class EarlyDisconnect {
        onStop = $hook({
          on: "stop",
          priority: "first",
          handler: () => {
            stoppingRedis.triggerClose(new AlephaError("connection closed"));
            stoppingSub.triggerClose(new AlephaError("connection closed"));
          },
        });
      }

      const stoppingApp = Alepha.create({
        env: { REDIS_URL: fake.url, LOG_LEVEL: "silent" },
      })
        .with({ provide: RedisProvider, use: InspectableBunRedisProvider })
        .with({
          provide: RedisSubscriberProvider,
          use: InspectableBunRedisSubscriberProvider,
        })
        .with(EarlyDisconnect);

      const stoppingErrors: string[] = [];
      stoppingApp.events.on("log:entry", ({ entry }) => {
        if (entry.level === "ERROR") {
          stoppingErrors.push(entry.message);
        }
      });

      stoppingRedis = stoppingApp.inject(
        RedisProvider,
      ) as InspectableBunRedisProvider;
      stoppingSub = stoppingApp.inject(
        RedisSubscriberProvider,
      ) as InspectableBunRedisSubscriberProvider;
      await stoppingApp.start();

      await stoppingApp.stop();
      await Bun.sleep(50);

      expect(stoppingErrors).toEqual([]);
    } finally {
      fake.stop();
    }
  });
});

// -------------------------------------------------------------------------------------------------------------------

/**
 * Bun's own client takes no listener for a pattern: these go through
 * `@redis/client`, on a connection of their own (#Q6736).
 */
describe("BunRedisSubscriberProvider, patterns", () => {
  class InspectableSubscriber extends BunRedisSubscriberProvider {
    public get patterns() {
      return this.patternClient;
    }
  }

  let alepha: Alepha;
  let redis: BunRedisProvider;
  let sub: InspectableSubscriber;

  beforeEach(async () => {
    alepha = Alepha.create({ env: { REDIS_URL: "redis://localhost:16379" } })
      .with({ provide: RedisProvider, use: BunRedisProvider })
      .with({ provide: RedisSubscriberProvider, use: InspectableSubscriber });
    redis = alepha.inject(BunRedisProvider);
    sub = alepha.inject(InspectableSubscriber);
    await alepha.start();
  });

  afterEach(async () => {
    await alepha.stop();
  });

  it("delivers the messages of a pattern, each with its channel", async () => {
    const root = `test:bun:psub:${randomUUID()}`;
    const received: Array<[string, string]> = [];

    await sub.pSubscribe(`${root}:*`, (message, channel) => {
      received.push([message, channel]);
    });
    await redis.publish(`${root}:a`, "one");
    await redis.publish(`${root}:b`, "two");

    await until(() => received.length === 2);
    expect(received).toEqual([
      ["one", `${root}:a`],
      ["two", `${root}:b`],
    ]);
  });

  it("opens one connection for patterns, on the first one only", async () => {
    const root = `test:bun:psub:${randomUUID()}`;
    await sub.subscribe(`${root}:literal`, () => {});
    expect(sub.patterns).toBeUndefined();

    const seen: string[] = [];
    await Promise.all([
      sub.pSubscribe(`${root}:a:*`, () => {
        seen.push("a");
      }),
      sub.pSubscribe(`${root}:b:*`, () => {
        seen.push("b");
      }),
    ]);

    await redis.publish(`${root}:a:1`, "x");
    await redis.publish(`${root}:b:1`, "x");
    await until(() => seen.length === 2);
    expect(seen.sort()).toEqual(["a", "b"]);
  });

  it("removes one callback and keeps the pattern's others", async () => {
    const root = `test:bun:psub:${randomUUID()}`;
    const first: string[] = [];
    const second: string[] = [];
    const callback = (message: string) => {
      first.push(message);
    };
    await sub.pSubscribe(`${root}:*`, callback);
    await sub.pSubscribe(`${root}:*`, (message) => {
      second.push(message);
    });

    await sub.pUnsubscribe(`${root}:*`, callback);
    await redis.publish(`${root}:a`, "after");

    await until(() => second.length === 1);
    expect(first).toEqual([]);
  });

  it("refuses a removal while disconnected, then takes it", async () => {
    const root = `test:bun:psub:${randomUUID()}`;
    const removed: string[] = [];
    const kept: string[] = [];
    const callback = (message: string) => {
      removed.push(message);
    };
    await sub.pSubscribe(`${root}:*`, callback);
    await sub.pSubscribe(`${root}:*`, (message) => {
      kept.push(message);
    });

    // Asked at the event: polled for, a quick reconnection goes unseen.
    const client = sub.patterns!;
    const refused = new Promise<string | undefined>((resolve) => {
      client.on("reconnecting", () =>
        resolve(rejection(sub.pUnsubscribe(`${root}:*`, callback))),
      );
    });
    const ready = new Promise<void>((resolve) => {
      client.on("ready", () => resolve());
    });
    const id = await client.sendCommand(["CLIENT", "ID"]);
    await redis.publisher.send("CLIENT", ["KILL", "ID", String(id)]);
    expect(await refused).toBe("Redis subscriber client is not ready");
    await ready;
    await sub.pUnsubscribe(`${root}:*`, callback);
    await redis.publish(`${root}:a`, "after");
    await until(() => kept.length === 1);
    expect(removed).toEqual([]);
  });

  it("refuses patterns once stopped, and takes them after a new start", async () => {
    const root = `test:bun:psub:${randomUUID()}`;
    await sub.pSubscribe(`${root}:*`, () => {});
    const before = sub.patterns!;

    await alepha.stop();
    expect(before.isOpen).toBe(false);
    expect(await rejection(sub.pSubscribe(`${root}:*`, () => {}))).toBe(
      "Redis subscriber client is not ready",
    );

    await alepha.start();
    const received: string[] = [];
    await sub.pSubscribe(`${root}:*`, (message) => {
      received.push(message);
    });
    await redis.publish(`${root}:a`, "again");
    await until(() => received.length === 1);
    expect(received).toEqual(["again"]);
  });

  it("leaves no connection behind when stopped while the first pattern opens it", async () => {
    // Right away, then once the connection itself is under way.
    for (const wait of [async () => {}, () => until(() => !!sub.patterns)]) {
      const opened: Array<{ isOpen: boolean }> = [];
      const create = redis.createPatternClient.bind(redis);
      redis.createPatternClient = async () => {
        const client = await create();
        opened.push(client);
        return client;
      };
      const outcome = rejection(sub.pSubscribe("test:bun:psub:*", () => {}));
      await wait();
      await alepha.stop();
      await until(() => opened.length === 1);
      await outcome;
      expect(opened[0]!.isOpen).toBe(false);

      redis.createPatternClient = create;
      await alepha.start();
    }
  });
});
