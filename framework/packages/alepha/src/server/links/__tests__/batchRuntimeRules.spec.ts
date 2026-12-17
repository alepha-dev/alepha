import {
  Alepha,
  RuntimeRulesProvider,
  RuntimeViolationRecorder,
  z,
} from "alepha";
import { $entity, $repository, db, ormRulesOptions } from "alepha/orm";
import { $action, ServerProvider } from "alepha/server";
import { describe, it } from "vitest";

import { ServerLinksProvider } from "../index.ts";

// #Q5356: each entry of a browser batch is a runtime unit of its own.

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
}

const boot = async () => {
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
});
