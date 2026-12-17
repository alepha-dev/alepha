import {
  Alepha,
  createMiddleware,
  RuntimeRulesProvider,
  RuntimeViolationRecorder,
  z,
} from "alepha";
import {
  $entity,
  $repository,
  db,
  type OrmRulesOptions,
  ormRulesOptions,
} from "alepha/orm";
import { $sse, ServerProvider, serverRulesOptions } from "alepha/server";
import { describe, it } from "vitest";

// #Q5312: runtime rules for $sse (sse.queries-per-event, sse.repeated-query).

const sleep = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const items = $entity({
  name: "sse_runtime_rules_items",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    label: z.text(),
  }),
});

class SseApi {
  items = $repository(items);

  // Three events, two queries each: 6 total, 2 per emit.
  healthy = $sse({
    path: "/sse/healthy",
    schema: { data: z.object({ n: z.integer() }) },
    handler: async ({ emit, close }) => {
      for (let i = 0; i < 3; i++) {
        await this.items.findMany({ where: { label: { eq: "a" } } });
        await this.items.count({ label: { eq: "a" } });
        emit({ n: i });
      }
      close();
    },
  });

  // Five distinct-site queries before one emit: crosses sse.queries-per-event.
  busyEmit = $sse({
    path: "/sse/busy-emit",
    schema: { data: z.object({ ok: z.boolean() }) },
    handler: async ({ emit, close }) => {
      await this.items.findMany({ where: { label: { eq: "1" } } });
      await this.items.findMany({ where: { label: { eq: "2" } } });
      await this.items.findMany({ where: { label: { eq: "3" } } });
      await this.items.findMany({ where: { label: { eq: "4" } } });
      await this.items.findMany({ where: { label: { eq: "5" } } });
      emit({ ok: true });
      close();
    },
  });

  // Queries run after the last emit (or with no emit) before close.
  trailing = $sse({
    path: "/sse/trailing",
    schema: { data: z.object({ ok: z.boolean() }) },
    handler: async ({ emit, close }) => {
      emit({ ok: true });
      await this.items.findMany({ where: { label: { eq: "1" } } });
      await this.items.findMany({ where: { label: { eq: "2" } } });
      await this.items.findMany({ where: { label: { eq: "3" } } });
      await this.items.findMany({ where: { label: { eq: "4" } } });
      close();
    },
  });

  // Cache hits do not count toward sse.queries-per-event or sse.repeated-query.
  cached = $sse({
    path: "/sse/cached",
    schema: { data: z.object({ ok: z.boolean() }) },
    handler: async ({ emit, close }) => {
      for (let i = 0; i < 6; i++) {
        await this.items.findMany(
          { where: { label: { eq: "cached" } } },
          { cache: { ttl: 60_000 } },
        );
      }
      emit({ ok: true });
      close();
    },
  });

  // N+1 loop from one call site within one window.
  nPlusOne = $sse({
    path: "/sse/n-plus-one",
    schema: { data: z.object({ n: z.integer() }) },
    handler: async ({ emit, close }) => {
      for (let i = 0; i < 5; i++) {
        await this.items.findMany({ where: { label: { eq: "loop" } } });
        emit({ n: i });
      }
      close();
    },
  });

  // Queries spread across two stream windows: each window stays under limit.
  acrossWindows = $sse({
    path: "/sse/across-windows",
    schema: { data: z.object({ n: z.integer() }) },
    handler: async ({ emit, close }) => {
      for (let i = 0; i < 2; i++) {
        await this.items.findMany({ where: { label: { eq: "w" } } });
        emit({ n: i });
      }
      await sleep(70);
      for (let i = 2; i < 4; i++) {
        await this.items.findMany({ where: { label: { eq: "w" } } });
        emit({ n: i });
      }
      close();
    },
  });

  // Tight polling loop: reports mid-stream when the window rolls over.
  midStreamPoll = $sse({
    path: "/sse/mid-stream-poll",
    schema: { data: z.object({ phase: z.text() }) },
    handler: async ({ emit, close }) => {
      for (let i = 0; i < 4; i++) {
        await this.items.findMany({ where: { label: { eq: "poll" } } });
      }
      await sleep(70);
      // Next query rolls the first window and emits a marker so the test can
      // observe the violation before the stream closes.
      await this.items.findMany({ where: { label: { eq: "poll" } } });
      emit({ phase: "rolled" });
      await sleep(20);
      close();
    },
  });

  // Override on $sse.
  allowed = $sse({
    path: "/sse/allowed",
    schema: { data: z.object({ ok: z.boolean() }) },
    rules: {
      "sse.queries-per-event": {
        limit: 10,
        reason: "spec: batches five queries before emitting",
      },
      "sse.repeated-query": {
        limit: 10,
        reason: "spec: five loop reads allowed",
      },
    },
    handler: async ({ emit, close }) => {
      for (let i = 0; i < 5; i++) {
        await this.items.findMany({ where: { label: { eq: "ok" } } });
      }
      emit({ ok: true });
      close();
    },
  });

  // Slow middleware before entering: $sse does not trigger request.slow-action.
  slowOpen = $sse({
    path: "/sse/slow-open",
    schema: { data: z.object({ ok: z.boolean() }) },
    use: [
      createMiddleware({
        name: "$slowOpen",
        handler:
          ({ next }) =>
          async (...args: unknown[]) => {
            await sleep(35);
            return next(...args);
          },
      }),
    ],
    handler: async ({ emit, close }) => {
      emit({ ok: true });
      close();
    },
  });
}

const boot = async (
  rules: Partial<Record<keyof OrmRulesOptions, object>> = {},
) => {
  const alepha = Alepha.create({
    env: { DATABASE_URL: "sqlite://:memory:", SERVER_PORT: 0 },
  }).with(SseApi);
  const violations = alepha.inject(RuntimeViolationRecorder);
  alepha.inject(RuntimeRulesProvider).options.coldStart = false;
  alepha.store.mut(ormRulesOptions, (current) => {
    const next = {
      ...current,
      "db.unbounded-read": { ...current["db.unbounded-read"], enabled: false },
    };
    for (const [key, value] of Object.entries(rules)) {
      (next as Record<string, object>)[key] = {
        ...(current as Record<string, object>)[key],
        ...value,
      };
    }
    return next;
  });
  alepha.store.mut(serverRulesOptions, (current) => ({
    ...current,
    "request.slow-action": { ...current["request.slow-action"], limit: 15 },
  }));
  await alepha.start();
  return {
    alepha,
    api: alepha.inject(SseApi),
    violations,
    hostname: alepha.inject(ServerProvider).hostname,
  };
};

const drain = async <T>(stream: AsyncIterable<T>): Promise<T[]> => {
  const events: T[] = [];
  for await (const event of stream) {
    events.push(event);
  }
  return events;
};

describe("SSE runtime rules", () => {
  describe("sse.queries-per-event", () => {
    it("resets the query count on each emit and skips db.too-many-queries", async ({
      expect,
    }) => {
      const { alepha, api, violations } = await boot({
        "sse.queries-per-event": { limit: 3 },
        "db.too-many-queries": { limit: 3 },
      });
      const events = await drain(await api.healthy.fetch());
      expect(events).toHaveLength(3);
      violations.expectNone("sse.queries-per-event");
      violations.expectNone("db.too-many-queries");
      await alepha.stop();
    });

    it("reports when statements between emits exceed the limit", async ({
      expect,
    }) => {
      const { alepha, api, violations } = await boot({
        "sse.queries-per-event": { limit: 3 },
      });
      const events = await drain(await api.busyEmit.fetch());
      expect(events).toHaveLength(1);
      expect(violations.expectOne("sse.queries-per-event")).toMatchObject({
        route: "/api/sse/busy-emit",
        method: "POST",
        measured: 5,
        limit: 3,
        unit: "queries",
      });
      violations.expectNone("db.too-many-queries");
      await alepha.stop();
    });

    it("judges trailing queries run after the last emit when the stream closes", async ({
      expect,
    }) => {
      const { alepha, api, violations } = await boot({
        "sse.queries-per-event": { limit: 3 },
      });
      await drain(await api.trailing.fetch());
      expect(violations.expectOne("sse.queries-per-event")).toMatchObject({
        route: "/api/sse/trailing",
        measured: 4,
        limit: 3,
        unit: "queries",
      });
      await alepha.stop();
    });

    it("does not count cache hits", async () => {
      const { alepha, api, violations } = await boot({
        "sse.queries-per-event": { limit: 3 },
        "sse.repeated-query": { limit: 3 },
      });
      await drain(await api.cached.fetch());
      violations.expectNone("sse.queries-per-event");
      violations.expectNone("sse.repeated-query");
      await alepha.stop();
    });

    it("still resets on emit when a server:request:before hook queries the database first", async ({
      expect,
    }) => {
      const { alepha, api, violations } = await boot({
        "sse.queries-per-event": { limit: 3 },
        "db.too-many-queries": { limit: 3 },
      });
      // Simulate an auth / session hook querying the DB before $sse.httpHandler
      // marks unit.state.sse = true.
      const unhook = alepha.events.on("server:request:before", async () => {
        await api.items.count({ label: { eq: "pre-auth" } });
      });
      try {
        const events = await drain(await api.healthy.fetch());
        expect(events).toHaveLength(3);
        violations.expectNone("sse.queries-per-event");
        violations.expectNone("db.too-many-queries");

        await drain(await api.busyEmit.fetch());
        expect(violations.expectOne("sse.queries-per-event")).toMatchObject({
          route: "/api/sse/busy-emit",
          measured: 5,
          limit: 3,
        });
      } finally {
        unhook();
        await alepha.stop();
      }
    });
  });

  describe("sse.repeated-query", () => {
    it("reports repeated queries from one call site within one window and skips db.repeated-query", async ({
      expect,
    }) => {
      const { alepha, api, violations } = await boot({
        "sse.repeated-query": { limit: 3, windowMs: 10_000 },
        "db.repeated-query": { limit: 3 },
      });
      await drain(await api.nPlusOne.fetch());
      const violation = violations.expectOne("sse.repeated-query");
      expect(violation).toMatchObject({
        route: "/api/sse/n-plus-one",
        method: "POST",
        measured: 5,
        limit: 3,
        unit: "queries",
        context: { op: "select", table: "sse_runtime_rules_items" },
      });
      expect(violation.stack).toContain("sse-runtime-rules.spec.ts");
      violations.expectNone("db.repeated-query");
      await alepha.stop();
    });

    it("resets the window after windowMs so a steady stream does not trigger a violation", async ({
      expect,
    }) => {
      const { alepha, api, violations } = await boot({
        "sse.repeated-query": { limit: 3, windowMs: 50 },
      });
      const events = await drain(await api.acrossWindows.fetch());
      expect(events).toHaveLength(4);
      violations.expectNone("sse.repeated-query");
      await alepha.stop();
    });

    it("reports a polling loop mid-stream when a window rolls over", async ({
      expect,
    }) => {
      const { alepha, api, violations } = await boot({
        "sse.repeated-query": { limit: 3, windowMs: 50 },
        "sse.queries-per-event": { limit: 20 },
      });
      const response = await api.midStreamPoll.fetch();
      let seenMidStream = 0;
      for await (const event of response) {
        if (event.phase === "rolled") {
          seenMidStream = violations.of("sse.repeated-query").length;
        }
      }
      expect(seenMidStream).toBe(1);
      expect(violations.expectOne("sse.repeated-query")).toMatchObject({
        route: "/api/sse/mid-stream-poll",
        measured: 4,
        limit: 3,
      });
      await alepha.stop();
    });
  });

  describe("overrides and server rules", () => {
    it("honours per-endpoint overrides on $sse", async () => {
      const { alepha, api, violations } = await boot({
        "sse.queries-per-event": { limit: 2 },
        "sse.repeated-query": { limit: 2 },
      });
      await drain(await api.allowed.fetch());
      violations.expectNone("sse.queries-per-event");
      violations.expectNone("sse.repeated-query");
      await alepha.stop();
    });

    it("skips request.slow-action on $sse endpoints", async ({ expect }) => {
      const { alepha, api, violations } = await boot();
      const events = await drain(await api.slowOpen.fetch());
      expect(events).toHaveLength(1);
      violations.expectNone("request.slow-action");
      await alepha.stop();
    });

    it("refuses a $sse rules override without a reason", ({ expect }) => {
      class BadSse {
        bad = $sse({
          path: "/sse/bad",
          rules: { "sse.queries-per-event": { limit: 50 } as never },
          handler: async ({ close }) => {
            close();
          },
        });
      }
      expect(() =>
        Alepha.create({ env: { SERVER_PORT: 0 } }).with(BadSse),
      ).toThrow(/has no reason/);
    });
  });
});
