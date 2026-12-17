import { Alepha, RuntimeViolationRecorder } from "alepha";
import {
  $cache,
  AlephaCache,
  CacheRuntimeRules,
  cacheRulesOptions,
} from "alepha/cache";
import { HttpClient, MemoryHttpClient } from "alepha/server";
import { describe, it } from "vitest";

describe("cache.low-hit-rate runtime rule (#Q5381)", () => {
  it("stays silent below minSamples and fires below-limit violation once hit rate drops under threshold", async ({
    expect,
  }) => {
    class Store {
      cold = $cache({
        name: "users:cold",
        handler: async (id: string) => ({ id }),
      });

      warm = $cache({
        name: "users:warm",
        handler: async (id: string) => ({ id }),
      });

      optedOut = $cache({
        name: "users:opted-out",
        rules: {
          "cache.low-hit-rate": {
            enabled: false,
            reason: "unique lookup keys by design",
          },
        },
        handler: async (id: string) => ({ id }),
      });
    }

    const alepha = Alepha.create().with(AlephaCache).with(Store);
    alepha.store.mut(cacheRulesOptions, (current) => ({
      ...current,
      "cache.low-hit-rate": {
        ...current["cache.low-hit-rate"],
        limit: 20,
        minSamples: 10,
      },
    }));
    const store = alepha.inject(Store);
    const recorder = alepha.inject(RuntimeViolationRecorder);
    await alepha.start();
    try {
      // Below minSamples (9 misses) -> zero violations
      for (let i = 0; i < 9; i++) {
        await store.cold(`miss-${i}`);
      }
      recorder.expectNone("cache.low-hit-rate");

      // 10th miss reaches minSamples -> 0% < 20% -> violation!
      await store.cold("miss-9");
      const v = recorder.expectOne("cache.low-hit-rate");
      expect(v).toMatchObject({
        rule: "cache.low-hit-rate",
        measured: 0,
        limit: 20,
        unit: "%",
        below: true,
        coldStart: false,
        context: {
          target: "users:cold",
          hits: 0,
          misses: 10,
          samples: 10,
        },
      });

      // Warm cache: 1 miss + 9 hits = 90% >= 20% -> no violation
      recorder.clear();
      await store.warm("same-key");
      for (let i = 0; i < 9; i++) {
        await store.warm("same-key");
      }
      recorder.expectNone("cache.low-hit-rate");

      // Opted-out cache: 10 misses -> no violation
      for (let i = 0; i < 10; i++) {
        await store.optedOut(`unique-${i}`);
      }
      recorder.expectNone("cache.low-hit-rate");
    } finally {
      await alepha.stop();
    }
  });

  it("counts cache:staleServed as a hit", async ({ expect }) => {
    const alepha = Alepha.create().with(AlephaCache);
    alepha.inject(CacheRuntimeRules);
    alepha.store.mut(cacheRulesOptions, (current) => ({
      ...current,
      "cache.low-hit-rate": {
        ...current["cache.low-hit-rate"],
        limit: 20,
        minSamples: 10,
      },
    }));
    const recorder = alepha.inject(RuntimeViolationRecorder);
    await alepha.start();
    try {
      // 7 misses + 3 staleServed = 30% hit rate >= 20% -> no violation
      for (let i = 0; i < 7; i++) {
        await alepha.events.emit("cache:missed", {
          container: "swr:feed",
          key: `k-${i}`,
        });
      }
      for (let i = 0; i < 3; i++) {
        await alepha.events.emit("cache:staleServed", {
          container: "swr:feed",
          key: `s-${i}`,
        });
      }
      recorder.expectNone("cache.low-hit-rate");
    } finally {
      await alepha.stop();
    }
  });

  it("refuses a $cache rule override without a reason", ({ expect }) => {
    class Bad {
      bad = $cache({
        name: "bad:cache",
        rules: {
          "cache.low-hit-rate": { enabled: false } as never,
        },
      });
    }
    expect(() =>
      Alepha.create().with(AlephaCache).with(Bad).inject(Bad),
    ).toThrow(/no reason/);
  });

  it("opts out HttpClient's internal http:client cache so uncached fetches never false-positive", async ({
    expect,
  }) => {
    const alepha = Alepha.create()
      .with({ provide: HttpClient, use: MemoryHttpClient })
      .with(AlephaCache);
    alepha.store.mut(cacheRulesOptions, (current) => ({
      ...current,
      "cache.low-hit-rate": {
        ...current["cache.low-hit-rate"],
        limit: 50,
        minSamples: 5,
      },
    }));
    const http = alepha.inject(MemoryHttpClient);
    http.on("*", "https://api.example.com/*", () => ({ ok: true }));
    const recorder = alepha.inject(RuntimeViolationRecorder);
    await alepha.start();
    try {
      for (let i = 0; i < 10; i++) {
        await http.fetch(`https://api.example.com/item/${i}`);
      }
      recorder.expectNone("cache.low-hit-rate");
    } finally {
      await alepha.stop();
    }
  });
});
