import { Alepha, z } from "alepha";
import {
  LogDestinationProvider,
  MemoryDestinationProvider,
} from "alepha/logger";
import { $entity, $repository, db, sql } from "alepha/orm";
import { $action, ServerProvider } from "alepha/server";
import { describe, it } from "vitest";

// #Q5164: every request counts and times its database queries.

const notes = $entity({
  name: "request_metrics_notes",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    title: z.text(),
  }),
});

class Api {
  notes = $repository(notes);

  // Three statements: an insert, a select, a raw query.
  three = $action({
    method: "POST",
    path: "/three",
    handler: async () => {
      await this.notes.create({ title: "a" });
      await this.notes.findMany({});
      await this.notes.query(
        sql`select 1 as one`,
        z.object({ one: z.number() }),
      );
      return "ok";
    },
  });

  // Five reads in a loop: past a budget of 4.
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

  none = $action({
    method: "GET",
    path: "/none",
    handler: () => "ok",
  });
}

const boot = async (env: Record<string, string | number> = {}) => {
  const alepha = Alepha.create({
    env: { DATABASE_URL: "sqlite://:memory:", SERVER_PORT: 0, ...env },
  })
    .with({ provide: LogDestinationProvider, use: MemoryDestinationProvider })
    .with(Api);
  await alepha.start();
  const hostname = alepha.inject(ServerProvider).hostname;
  const warnings = () =>
    alepha
      .inject(MemoryDestinationProvider)
      .logs.filter((l) => l.level === "WARN")
      .map((l) => l.message);
  return { alepha, hostname, warnings };
};

const dbTiming = (header: string | null) =>
  header?.split(", ").find((entry) => entry.startsWith("db;"));

describe("request database metrics", () => {
  it("counts each statement of a request in Server-Timing", async ({
    expect,
  }) => {
    const { alepha, hostname } = await boot();
    const response = await fetch(`${hostname}/api/three`, { method: "POST" });
    expect(response.status).toBe(200);
    expect(dbTiming(response.headers.get("server-timing"))).toMatch(
      /^db;dur=[0-9.]+;desc="3 queries"$/,
    );
    await alepha.stop();
  });

  it("keeps requests apart", async ({ expect }) => {
    const { alepha, hostname } = await boot();
    const [a, b] = await Promise.all([
      fetch(`${hostname}/api/three`, { method: "POST" }),
      fetch(`${hostname}/api/loop`),
    ]);
    expect(dbTiming(a.headers.get("server-timing"))).toContain('"3 queries"');
    expect(dbTiming(b.headers.get("server-timing"))).toContain('"5 queries"');
    await alepha.stop();
  });

  it("writes no db entry for a request without queries", async ({ expect }) => {
    const { alepha, hostname } = await boot();
    const response = await fetch(`${hostname}/api/none`);
    expect(dbTiming(response.headers.get("server-timing"))).toBeUndefined();
    await alepha.stop();
  });

  it("warns when a request runs more queries than the budget", async ({
    expect,
  }) => {
    const { alepha, hostname, warnings } = await boot({
      SERVER_DB_QUERY_WARN: 4,
    });
    await fetch(`${hostname}/api/three`, { method: "POST" });
    expect(warnings()).not.toContain("Request ran many database queries");
    await fetch(`${hostname}/api/loop`);
    expect(warnings()).toContain("Request ran many database queries");
    await alepha.stop();
  });

  it("measures nothing outside a request", async ({ expect }) => {
    const { alepha } = await boot();
    await alepha.inject(Api).notes.findMany({});
    expect(alepha.store.getUntracked("alepha.request.metrics")).toBeUndefined();
    await alepha.stop();
  });
});
