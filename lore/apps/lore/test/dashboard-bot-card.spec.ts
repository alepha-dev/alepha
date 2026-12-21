import { DashboardTools } from "@lore/core/mcp";
import { projectDashboardCards } from "@lore/core/schemas";
import { createPresetRanks } from "@lore/core/testing";
import { Alepha } from "alepha";
import { $repository } from "alepha/orm";
import { currentUserAtom, type UserAccountToken } from "alepha/security";
import { afterEach, beforeEach, describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";
import {
  createTestProject,
  TestEntityRepositories,
} from "./fixtures/entities.ts";

class Rows extends TestEntityRepositories {
  tiles = $repository(projectDashboardCards);
}

const stat = {
  type: "stat",
  label: "Open quests",
  value: 12,
  source: { tool: "quest_list" },
};

/**
 * The Bot card tile (#E252, #Q5928): a card of display blocks held by a
 * dashboard tile, written over MCP. The project has no Chat capability: the
 * tile is the dashboard's, and needs none.
 */
describe("Bot card tile", () => {
  let alepha: Alepha;
  let rows: Rows;
  let tools: DashboardTools;
  let project: Awaited<ReturnType<typeof createTestProject>>;
  let owner: UserAccountToken;
  const call = (tool: any, params: object) =>
    alepha.context.run(() => {
      alepha.store.set(currentUserAtom, owner);
      return tool.execute({ project: project.id, ...params });
    }) as Promise<any>;
  const add = (card: unknown) =>
    call(tools.dashboard_card_add, { metric: "card", filters: { card } });

  beforeEach(async () => {
    alepha = Alepha.create({
      env: {
        DATABASE_URL: ":memory:",
        SERVER_PORT: 0,
        LOG_LEVEL: "silent",
        APP_SECRET: "a-spec-secret-that-is-not-the-default-one",
      },
    });
    bootLore(alepha, ["api", "mcp"]);
    rows = alepha.inject(Rows);
    tools = alepha.inject(DashboardTools);
    await alepha.start();
    project = await createTestProject(alepha, { capabilities: [] });
    await createPresetRanks(alepha, project.id);
    await rows.users.updateById(project.createdBy, { roles: ["user"] });
    owner = { id: project.createdBy, roles: ["user"] };
  });
  afterEach(async () => {
    await alepha.stop();
  });

  it("holds a card, two columns by two rows, and replaces it in place", async ({
    expect,
  }) => {
    const card = { v: 1, title: "Weekly summary", blocks: [stat] };
    const made = await add(card);
    expect(made).toMatchObject({
      metric: "card",
      size: 2,
      height: 2,
      filters: { card },
    });

    const next = {
      v: 1,
      title: "Weekly summary",
      blocks: [{ ...stat, value: 9 }],
    };
    const updated = await call(tools.dashboard_card_update, {
      card: made.id,
      filters: { card: next },
    });
    expect(updated).toMatchObject({ id: made.id, filters: { card: next } });

    const { cards } = await call(tools.dashboard_card_list, {});
    const held = cards.filter((it: any) => it.metric === "card");
    expect(held).toHaveLength(1);
    expect(held[0].filters.card).toEqual(next);
  });

  it("is listed by dashboard_metric_catalog with the format of a card", async ({
    expect,
  }) => {
    const { metrics } = await call(tools.dashboard_metric_catalog, {});
    const entry = metrics.find((it: any) => it.key === "card");
    expect(entry).toMatchObject({
      presentation: "card",
      scopeKinds: ["projects"],
      defaultSize: { size: 2, height: 2 },
      defaultFilters: {},
    });
    expect(JSON.stringify(entry.filters)).toContain("progress");
  });

  it("refuses an input block, naming its place", async ({ expect }) => {
    for (const block of [
      { type: "actions", buttons: [{ label: "Go", posts: "Go" }] },
      {
        type: "choice",
        label: "Which?",
        options: [{ label: "A" }, { label: "B" }],
      },
      { type: "field", name: "why", label: "Why", input: "text" },
      {
        type: "form",
        fields: [{ name: "why", label: "Why", input: "text" }],
      },
    ]) {
      await expect(add({ v: 1, blocks: [stat, block] })).rejects.toThrow(
        /card\.blocks\[1\].*display blocks only/,
      );
    }
  });

  it("refuses a malformed card with the path and the rule", async ({
    expect,
  }) => {
    await expect(
      add({ v: 1, blocks: [{ type: "stat", label: "Open", value: 1 }] }),
    ).rejects.toThrow(/card\.blocks\[0\]\.source/);
    await expect(
      add({ v: 1, blocks: [stat, { type: "hologram" }] }),
    ).rejects.toThrow(/card\.blocks\[1\]\.type: expected one of text, stat/);
    await expect(
      add({ v: 1, blocks: [{ type: "text", text: 3 }] }),
    ).rejects.toThrow(/card\.blocks\[0\]\.text: expected string/);
    await expect(add({ v: 2, blocks: [stat] })).rejects.toThrow(/card\.v/);
    await expect(
      add({
        v: 1,
        blocks: [
          {
            type: "table",
            columns: ["A"],
            rows: [["1", "2"]],
            source: { unverified: "gh" },
          },
        ],
      }),
    ).rejects.toThrow(/card\.blocks\[0\]\.rows\[0\]/);
  });

  it("refuses a card over 16 KB", async ({ expect }) => {
    const text = "a".repeat(3900);
    await expect(
      add({
        v: 1,
        blocks: Array.from({ length: 5 }, () => ({ type: "text", text })),
      }),
    ).rejects.toThrow(/card: The card is \d+ bytes/);
  });

  it("names the path and the rule for every metric, not the card's alone", async ({
    expect,
  }) => {
    await expect(
      call(tools.dashboard_card_add, {
        metric: "note",
        filters: { markdown: 3 },
      }),
    ).rejects.toThrow(/Invalid filters for metric note: markdown: /);
  });

  it("keeps a stored block this version does not know, and still resizes the tile", async ({
    expect,
  }) => {
    const made = await add({ v: 1, title: "Later", blocks: [stat] });
    const stored = {
      card: {
        v: 1,
        title: "Later",
        blocks: [stat, { type: "hologram", depth: 3 }],
      },
    };
    await rows.tiles.updateById(made.id, { filters: stored });

    const { cards } = await call(tools.dashboard_card_list, {});
    expect(cards.find((it: any) => it.id === made.id).filters).toEqual(stored);

    const resized = await call(tools.dashboard_card_update, {
      card: made.id,
      size: 3,
      section: "Later on",
    });
    expect(resized).toMatchObject({
      size: 3,
      section: "Later on",
      filters: stored,
    });
    expect((await rows.tiles.getById(made.id)).filters).toEqual(stored);
  });

  it("reads as empty with no card", async ({ expect }) => {
    const made = await call(tools.dashboard_card_add, { metric: "card" });
    expect(made.filters).toEqual({});
  });
});
