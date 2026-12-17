import {
  $inject,
  Alepha,
  RuntimeRulesProvider,
  RuntimeViolationRecorder,
  z,
} from "alepha";
import {
  $entity,
  $repository,
  DatabaseProvider,
  db,
  type OrmRulesOptions,
  ormRulesOptions,
  sql,
} from "alepha/orm";
import { $action, ServerProvider } from "alepha/server";
import { MemoryTraceProvider } from "alepha/tracing";
import { describe, it } from "vitest";

// #Q5306: the database's runtime rules (#E215).

const notes = $entity({
  name: "runtime_rules_notes",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    title: z.text(),
  }),
});

class Api {
  notes = $repository(notes);
  database = $inject(DatabaseProvider);

  // One atomic batch of twelve distinct statements: one call, no loop.
  batch = $action({
    method: "POST",
    path: "/batch",
    handler: async () => {
      await this.database.atomicBatch(
        Array.from({ length: 12 }, () =>
          this.notes.insertStatement({
            id: crypto.randomUUID(),
            title: "batched",
          }),
        ),
      );
      return "ok";
    },
  });

  // The same batch inside an open transaction: the statements run in it.
  batchInTx = $action({
    method: "POST",
    path: "/batch-in-tx",
    handler: async () => {
      await this.database.transactional(() =>
        this.database.atomicBatch(
          Array.from({ length: 12 }, () =>
            this.notes.insertStatement({
              id: crypto.randomUUID(),
              title: "batched",
            }),
          ),
        ),
      );
      return "ok";
    },
  });

  // Five atomic batches in a loop: a loop all the same.
  batchLoop = $action({
    method: "POST",
    path: "/batch-loop",
    handler: async () => {
      for (let i = 0; i < 5; i++) {
        await this.database.atomicBatch([
          this.notes.insertStatement({ id: crypto.randomUUID(), title: "a" }),
          this.notes.insertStatement({ id: crypto.randomUUID(), title: "b" }),
        ]);
      }
      return "ok";
    },
  });

  // Five raw statements in a loop.
  rawLoop = $action({
    method: "GET",
    path: "/raw-loop",
    handler: async () => {
      for (let i = 0; i < 5; i++) {
        await this.database.execute(sql`select 1`);
      }
      return "ok";
    },
  });

  // Five reads from one call site: a query in a loop.
  loop = $action({
    method: "GET",
    path: "/loop",
    handler: async () => {
      for (let i = 0; i < 5; i++) {
        await this.notes.findMany({});
      }
      return "ok";
    },
  });

  // Five reads of one shape from five call sites: no loop.
  spread = $action({
    method: "GET",
    path: "/spread",
    handler: async () => {
      await this.notes.findMany({});
      await this.notes.findMany({});
      await this.notes.findMany({});
      await this.notes.findMany({});
      await this.notes.findMany({});
      return "ok";
    },
  });

  // Five reads in a loop, the first one only reaching the database.
  cached = $action({
    method: "GET",
    path: "/cached",
    handler: async () => {
      for (let i = 0; i < 5; i++) {
        await this.notes.findMany({}, { cache: { ttl: 60_000 } });
      }
      return "ok";
    },
  });

  // The same loop, on a route that says why it may.
  allowed = $action({
    method: "GET",
    path: "/allowed",
    rules: {
      "db.repeated-query": {
        limit: 10,
        reason: "spec: reads one row per item, five at most",
      },
    },
    handler: async () => {
      for (let i = 0; i < 5; i++) {
        await this.notes.findMany({});
      }
      return "ok";
    },
  });
}

const boot = async (
  rules: Partial<Record<keyof OrmRulesOptions, object>> = {},
  traced = false,
) => {
  const alepha = Alepha.create({
    env: { DATABASE_URL: "sqlite://:memory:", SERVER_PORT: 0 },
  }).with(Api);
  if (traced) {
    // Recording: every statement then runs under its span.
    alepha.inject(MemoryTraceProvider);
  }
  const violations = alepha.inject(RuntimeViolationRecorder);
  alepha.inject(RuntimeRulesProvider).options.coldStart = false;
  alepha.store.mut(ormRulesOptions, (current) => {
    // Off unless a spec asks: the other rules' specs read whole tables.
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
  await alepha.start();
  const hostname = alepha.inject(ServerProvider).hostname;
  return { alepha, hostname, violations, api: alepha.inject(Api) };
};

describe("database runtime rules", () => {
  describe("db.repeated-query", () => {
    it("reports a query run in a loop, with its call site", async ({
      expect,
    }) => {
      const { alepha, hostname, violations } = await boot({
        "db.repeated-query": { limit: 3 },
      });
      await fetch(`${hostname}/api/loop`);
      const violation = violations.expectOne("db.repeated-query");
      expect(violation).toMatchObject({
        route: "/api/loop",
        method: "GET",
        measured: 5,
        limit: 3,
        unit: "queries",
        context: { op: "select", table: "runtime_rules_notes" },
      });
      expect(violation.stack).toContain("runtime-rules.spec.ts");
      await alepha.stop();
    });

    it("tells call sites apart", async ({ expect }) => {
      const { alepha, hostname, violations } = await boot({
        "db.repeated-query": { limit: 3 },
      });
      await fetch(`${hostname}/api/spread`);
      violations.expectNone("db.repeated-query");
      expect(violations.violations).toEqual([]);
      await alepha.stop();
    });

    it("tells call sites apart under tracing too", async () => {
      const { alepha, hostname, violations } = await boot(
        { "db.repeated-query": { limit: 3 } },
        true,
      );
      await fetch(`${hostname}/api/spread`);
      violations.expectNone("db.repeated-query");
      await fetch(`${hostname}/api/loop`);
      violations.expectOne("db.repeated-query");
      await alepha.stop();
    });

    it("does not count a cache hit", async ({ expect }) => {
      const { alepha, hostname, violations } = await boot({
        "db.repeated-query": { limit: 3 },
      });
      const response = await fetch(`${hostname}/api/cached`);
      expect(response.headers.get("server-timing")).toContain('"1 queries"');
      violations.expectNone("db.repeated-query");
      await alepha.stop();
    });

    it("honours the route's override", async () => {
      const { alepha, hostname, violations } = await boot({
        "db.repeated-query": { limit: 3 },
      });
      await fetch(`${hostname}/api/allowed`);
      violations.expectNone("db.repeated-query");
      await alepha.stop();
    });

    it("counts an atomic batch once, at its caller, in a transaction or not (#Q5355)", async ({
      expect,
    }) => {
      const { alepha, hostname, violations } = await boot({
        "db.repeated-query": { limit: 3 },
      });
      for (const path of ["batch", "batch-in-tx"]) {
        const response = await fetch(`${hostname}/api/${path}`, {
          method: "POST",
        });
        expect(response.status).toBe(200);
        violations.expectNone();
      }
      expect(await alepha.inject(Api).notes.count()).toBe(24);
      await alepha.stop();
    });

    it("still counts each statement of a batch toward db.too-many-queries", async ({
      expect,
    }) => {
      const { alepha, hostname, violations } = await boot({
        "db.too-many-queries": { limit: 10 },
      });
      await fetch(`${hostname}/api/batch`, { method: "POST" });
      expect(violations.expectOne("db.too-many-queries").measured).toBe(12);
      await alepha.stop();
    });

    it("reports a loop of atomic batches at the loop's line", async ({
      expect,
    }) => {
      const { alepha, hostname, violations } = await boot({
        "db.repeated-query": { limit: 3 },
      });
      await fetch(`${hostname}/api/batch-loop`, { method: "POST" });
      const violation = violations.expectOne("db.repeated-query");
      expect(violation).toMatchObject({ measured: 5, context: { op: "raw" } });
      // The app's caller, not the driver's transaction frames.
      expect(violation.stack?.split("\n")[0]).toContain(
        "runtime-rules.spec.ts",
      );
      await alepha.stop();
    });

    it("reports a raw statement run in a loop", async ({ expect }) => {
      const { alepha, hostname, violations } = await boot({
        "db.repeated-query": { limit: 3 },
      });
      await fetch(`${hostname}/api/raw-loop`);
      expect(violations.expectOne("db.repeated-query")).toMatchObject({
        measured: 5,
        context: { op: "raw" },
      });
      await alepha.stop();
    });

    it("judges a job run or a websocket message as a unit of its own", async ({
      expect,
    }) => {
      const { alepha, api, violations } = await boot({
        "db.repeated-query": { limit: 3 },
        "db.too-many-queries": { limit: 1 },
      });
      await alepha
        .inject(RuntimeRulesProvider)
        .runUnit({ kind: "job", route: "nightly-sync" }, async () => {
          for (let i = 0; i < 4; i++) {
            await api.notes.findMany({});
          }
        });
      expect(violations.expectOne("db.repeated-query")).toMatchObject({
        route: "nightly-sync",
        measured: 4,
      });
      // The count of statements is a request's rule only.
      violations.expectNone("db.too-many-queries");
      await alepha.stop();
    });
  });

  describe("db.too-many-queries", () => {
    it("reports a request running more statements than the limit", async ({
      expect,
    }) => {
      const { alepha, hostname, violations } = await boot({
        "db.too-many-queries": { limit: 4 },
      });
      await fetch(`${hostname}/api/spread`);
      expect(violations.expectOne("db.too-many-queries")).toMatchObject({
        route: "/api/spread",
        measured: 5,
        limit: 4,
        unit: "queries",
      });
      await alepha.stop();
    });
  });

  describe("db.slow-query", () => {
    it("reports a statement over the limit, as its shape and call site, out of a request too", async ({
      expect,
    }) => {
      const { alepha, api, violations } = await boot({
        "db.slow-query": { limit: 0 },
      });
      await api.notes.create({ title: "a" });
      const violation = violations
        .of("db.slow-query")
        .find((it) => it.context.op === "insert");
      expect(violation).toMatchObject({
        unit: "ms",
        limit: 0,
        context: { op: "insert", table: "runtime_rules_notes" },
      });
      expect(violation?.route).toBeUndefined();
      expect(violation?.stack).toContain("runtime-rules.spec.ts");
      await alepha.stop();
    });

    it("never records the SQL", async ({ expect }) => {
      const { alepha, api, violations } = await boot({
        "db.slow-query": { limit: 0 },
      });
      await api.notes.findMany({ where: { title: { eq: "secret" } } });
      for (const violation of violations.violations) {
        expect(JSON.stringify(violation.context)).not.toContain("secret");
        expect(JSON.stringify(violation.context)).not.toContain("SELECT");
      }
      await alepha.stop();
    });
  });

  // #Q5308
  describe("db.unbounded-read", () => {
    const seed = async (api: Api, count: number) => {
      for (let i = 0; i < count; i++) {
        await api.notes.create({ title: "a" });
      }
    };

    it("reports a read returning more rows than the limit", async ({
      expect,
    }) => {
      const { alepha, api, violations } = await boot({
        "db.unbounded-read": { enabled: true, limit: 3 },
      });
      await seed(api, 5);
      await api.notes.findMany({ where: { title: { eq: "a" } } });
      const violation = violations.expectOne("db.unbounded-read");
      expect(violation).toMatchObject({
        measured: 5,
        limit: 3,
        unit: "rows",
        context: { op: "select", table: "runtime_rules_notes", kind: "rows" },
      });
      expect(violation.stack).toContain("runtime-rules.spec.ts");
      await alepha.stop();
    });

    it("reports a read of the whole table during a request, whatever it returns", async ({
      expect,
    }) => {
      const { alepha, api, violations } = await boot({
        "db.unbounded-read": { enabled: true, limit: 3 },
      });
      const rules = alepha.inject(RuntimeRulesProvider);
      // Even on a cold route, full-table reads have no cold-start limit (#Q5491).
      rules.options.coldStart = true;
      await rules.runUnit({ kind: "request", route: "/api/notes" }, () =>
        api.notes.findMany({}),
      );
      expect(violations.expectOne("db.unbounded-read")).toMatchObject({
        route: "/api/notes",
        measured: 0,
        limit: 0,
        coldStart: false,
        context: { kind: "full-table" },
      });
      // A job sweeping the table reads it all on purpose, and so may code
      // outside any unit; a distinct read returns values, not rows.
      await rules.runUnit({ kind: "job", route: "sweep" }, () =>
        api.notes.findMany({}),
      );
      await api.notes.findMany({});
      await rules.runUnit({ kind: "request", route: "/api/titles" }, () =>
        api.notes.findMany({ distinct: ["title"] }),
      );
      expect(violations.of("db.unbounded-read")).toHaveLength(1);
      await alepha.stop();
    });

    it("leaves a child list, a bounded read and a raw query alone", async () => {
      const { alepha, api, violations } = await boot({
        "db.unbounded-read": { enabled: true, limit: 3 },
      });
      await seed(api, 2);
      await api.notes.findMany({ where: { title: { eq: "a" } } });
      await api.notes.findMany({ limit: 10 });
      await api.notes.findMany({ where: { and: [{ title: { eq: "a" } }] } });
      await api.notes.query(sql`select * from runtime_rules_notes`);
      violations.expectNone("db.unbounded-read");
      await alepha.stop();
    });

    it("can leave the whole-table shape alone", async () => {
      const { alepha, api, violations } = await boot({
        "db.unbounded-read": { enabled: true, limit: 3, fullTable: false },
      });
      await alepha
        .inject(RuntimeRulesProvider)
        .runUnit({ kind: "request", route: "/api/notes" }, () =>
          api.notes.findMany({}),
        );
      violations.expectNone("db.unbounded-read");
      await alepha.stop();
    });
  });
});
