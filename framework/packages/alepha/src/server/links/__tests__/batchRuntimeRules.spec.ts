import {
  Alepha,
  RuntimeRulesProvider,
  RuntimeViolationRecorder,
  z,
} from "alepha";
import { $entity, $repository, db, ormRulesOptions } from "alepha/orm";
import { $action, ServerProvider, serverRulesOptions } from "alepha/server";
import { describe, it } from "vitest";

import { ServerLinksProvider } from "../index.ts";

// #Q5356, #Q5484: each entry of a browser batch is a runtime unit of its own.

const items = $entity({
  name: "batch_rules_items",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    title: z.text(),
  }),
});

class App {
  items = $repository(items);

  // One read per call, from one line: what a page's list does.
  list = $action({
    method: "GET",
    path: "/items",
    schema: { query: z.object({ filter: z.text().optional() }) },
    handler: async () => {
      await this.items.findMany({ where: { title: { ne: "x" } } });
      return "ok";
    },
  });

  // A query in a loop, inside one entry.
  loop = $action({
    method: "GET",
    path: "/loop",
    handler: async () => {
      for (let i = 0; i < 5; i++) {
        await this.items.findMany({ where: { title: { ne: "x" } } });
      }
      return "ok";
    },
  });

  // The same loop, on an action that says why it may.
  allowed = $action({
    method: "GET",
    path: "/allowed",
    rules: {
      "db.repeated-query": {
        limit: 10,
        reason: "spec: one read per item, five at most",
      },
    },
    handler: async () => {
      for (let i = 0; i < 5; i++) {
        await this.items.findMany({ where: { title: { ne: "x" } } });
      }
      return "ok";
    },
  });

  // Oversized JSON payload without an override.
  big = $action({
    method: "GET",
    path: "/big",
    schema: { response: z.object({ data: z.string() }) },
    handler: () => ({ data: "x".repeat(600) }),
  });

  // Oversized JSON payload that opted out of response.too-large.
  bigOptOut = $action({
    method: "GET",
    path: "/big-opt-out",
    schema: { response: z.object({ data: z.string() }) },
    rules: {
      "response.too-large": {
        enabled: false,
        reason: "spec: full archive download",
      },
    },
    handler: () => ({ data: "x".repeat(600) }),
  });

  // Oversized JSON payload with a raised response.too-large limit.
  bigRaised = $action({
    method: "GET",
    path: "/big-raised",
    schema: { response: z.object({ data: z.string() }) },
    rules: {
      "response.too-large": {
        limit: 2000,
        reason: "spec: wider response budget",
      },
    },
    handler: () => ({ data: "x".repeat(600) }),
  });

  // Medium payload: under the limit alone, over when combined with a sibling.
  mediumA = $action({
    method: "GET",
    path: "/medium-a",
    schema: { response: z.object({ data: z.string() }) },
    handler: () => ({ data: "a".repeat(350) }),
  });

  mediumB = $action({
    method: "GET",
    path: "/medium-b",
    schema: { response: z.object({ data: z.string() }) },
    handler: () => ({ data: "b".repeat(300) }),
  });

  // Slow handler that runs one DB query.
  slow = $action({
    method: "GET",
    path: "/slow",
    handler: async () => {
      await this.items.findMany({ where: { title: { ne: "x" } } });
      await new Promise((resolve) => setTimeout(resolve, 60));
      return "ok";
    },
  });

  // Slow handler with an explicit request.slow-action override.
  slowAllowed = $action({
    method: "GET",
    path: "/slow-allowed",
    rules: {
      "request.slow-action": {
        limit: 2000,
        reason: "spec: intentionally slow action",
      },
    },
    handler: async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
      return "ok";
    },
  });

  // Silent action excluded from all runtime rules.
  quiet = $action({
    method: "GET",
    path: "/quiet",
    silent: true,
    schema: { response: z.object({ data: z.string() }) },
    handler: async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
      return { data: "q".repeat(600) };
    },
  });
}

const boot = async (overrides?: {
  responseLimit?: number;
  slowActionLimit?: number;
}) => {
  const alepha = Alepha.create({
    env: { DATABASE_URL: "sqlite://:memory:", SERVER_PORT: 0 },
  })
    .with(App)
    .with(ServerLinksProvider);
  const violations = alepha.inject(RuntimeViolationRecorder);
  alepha.inject(RuntimeRulesProvider).options.coldStart = false;
  alepha.store.mut(ormRulesOptions, (current) => ({
    ...current,
    "db.repeated-query": { ...current["db.repeated-query"], limit: 3 },
  }));
  alepha.store.mut(serverRulesOptions, (current) => ({
    ...current,
    "response.too-large": {
      ...current["response.too-large"],
      limit: overrides?.responseLimit ?? current["response.too-large"].limit,
    },
    "request.slow-action": {
      ...current["request.slow-action"],
      limit: overrides?.slowActionLimit ?? current["request.slow-action"].limit,
    },
  }));
  await alepha.start();
  const batch = async (entries: Array<{ action: string; query?: object }>) => {
    const res = await fetch(
      `${alepha.inject(ServerProvider).hostname}/api/_batch`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(entries),
      },
    );
    return (await res.json()) as Array<{ status: number }>;
  };
  return { alepha, violations, batch };
};

describe("runtime rules in POST /api/_batch", () => {
  it("judges each entry as its own request: twelve calls of one list action are not a loop", async ({
    expect,
  }) => {
    const { alepha, violations, batch } = await boot();
    const results = await batch(
      Array.from({ length: 12 }, (_, i) => ({
        action: "list",
        query: { filter: `f${i}` },
      })),
    );
    expect(results.map((it) => it.status)).toEqual(Array(12).fill(200));
    violations.expectNone();
    await alepha.stop();
  });

  it("still reports a loop inside one entry, naming its action", async ({
    expect,
  }) => {
    const { alepha, violations, batch } = await boot();
    await batch([{ action: "list" }, { action: "loop" }]);
    expect(violations.expectOne("db.repeated-query")).toMatchObject({
      route: "/api/loop",
      method: "GET",
      measured: 5,
    });
    await alepha.stop();
  });

  it("applies the entry's action's own rule overrides", async () => {
    const { alepha, violations, batch } = await boot();
    await batch([{ action: "allowed" }]);
    violations.expectNone();
    await alepha.stop();
  });

  it("judges response.too-large per entry and names the action instead of POST /api/_batch", async ({
    expect,
  }) => {
    const { alepha, violations, batch } = await boot({ responseLimit: 500 });
    const results = await batch([{ action: "list" }, { action: "big" }]);
    expect(results.map((it) => it.status)).toEqual([200, 200]);

    const violation = violations.expectOne("response.too-large");
    expect(violation).toMatchObject({
      rule: "response.too-large",
      route: "/api/big",
      method: "GET",
      limit: 500,
      unit: "bytes",
    });
    expect(violation.measured).toBeGreaterThan(600);
    await alepha.stop();
  });

  it("honors per-action response.too-large overrides without blaming POST /api/_batch", async ({
    expect,
  }) => {
    const { alepha, violations, batch } = await boot({ responseLimit: 500 });
    const results = await batch([
      { action: "bigOptOut" },
      { action: "bigRaised" },
      { action: "quiet" },
    ]);
    expect(results.map((it) => it.status)).toEqual([200, 200, 200]);
    violations.expectNone("response.too-large");
    await alepha.stop();
  });

  it("reports aggregate response.too-large with top action breakdown when multiple entries cross the limit together", async ({
    expect,
  }) => {
    const { alepha, violations, batch } = await boot({ responseLimit: 500 });
    const results = await batch([
      { action: "mediumA" },
      { action: "mediumB" },
      { action: "bigOptOut" },
    ]);
    expect(results.map((it) => it.status)).toEqual([200, 200, 200]);

    const violation = violations.expectOne("response.too-large");
    expect(violation).toMatchObject({
      rule: "response.too-large",
      route: "/api/_batch",
      method: "POST",
      limit: 500,
      unit: "bytes",
      context: {
        entries: 3,
      },
    });
    const topActions = String(violation.context.topActions ?? "");
    expect(topActions).toContain("mediumA:");
    expect(topActions).toContain("mediumB:");
    // Opted-out entry is excluded from the aggregate sum and attribution.
    expect(topActions).not.toContain("bigOptOut");
    expect(violation.measured).toBeLessThan(800);
    await alepha.stop();
  });

  it("judges request.slow-action per entry with its own DB metrics and honors overrides", async ({
    expect,
  }) => {
    const { alepha, violations, batch } = await boot({ slowActionLimit: 25 });
    const results = await batch([
      { action: "list" },
      { action: "slow" },
      { action: "slowAllowed" },
      { action: "quiet" },
    ]);
    expect(results.map((it) => it.status)).toEqual([200, 200, 200, 200]);

    const violation = violations.expectOne("request.slow-action");
    expect(violation).toMatchObject({
      rule: "request.slow-action",
      route: "/api/slow",
      method: "GET",
      limit: 25,
      unit: "ms",
      context: {
        dbQueries: 1,
      },
    });
    expect(violation.measured).toBeGreaterThanOrEqual(25);
    await alepha.stop();
  });
});
