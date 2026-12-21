import { ProjectDashboardCardService } from "@lore/core/api";
import { DashboardTools } from "@lore/core/mcp";
import { projectDashboardCards } from "@lore/core/schemas";
import { createPresetRanks } from "@lore/core/testing";
import { Alepha } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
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

  /**
   * What a snapshot says of itself (#Q5929): its age, and whether Lore
   * copied the card itself.
   */
  describe("age and provenance", () => {
    const card = { v: 1 as const, title: "Weekly", blocks: [stat] };
    const messageId = "01900000-0000-7000-8000-0000000000aa";
    const shownAt = "2026-01-02T03:04:05.000Z";
    const pin = () =>
      alepha.inject(ProjectDashboardCardService).add(
        project.id,
        undefined,
        {
          metric: "card",
          scope: { kind: "projects", projectIds: [project.id] },
          filters: { card },
        },
        { messageId, cardIndex: 1, shownAt },
      );
    const later = async () => {
      const time = alepha.inject(DateTimeProvider);
      time.pause();
      // Seconds: days would run every scheduled job of the app.
      await time.travel(5, "second");
      return time.nowISOString();
    };
    const listed = async (id: number) => {
      const { cards } = await call(tools.dashboard_card_list, {});
      return cards.find((it: any) => it.id === id);
    };

    it("dates a written card from the write, and does not verify it", async ({
      expect,
    }) => {
      const made = await add(card);
      expect(made.verified).toBe(false);
      expect(Date.parse(made.contentAt)).toBeGreaterThan(0);

      const at = await later();
      const same = await call(tools.dashboard_card_update, {
        card: made.id,
        filters: { card },
      });
      expect(same.contentAt).toBe(at);
      expect(same.verified).toBe(false);
    });

    it("leaves the age and the provenance alone on a resize, a section, a move and a scope", async ({
      expect,
    }) => {
      const made = await pin();
      expect(made).toMatchObject({ contentAt: shownAt, verified: true });
      const other = await add(card);
      await later();
      await call(tools.dashboard_card_update, { card: made.id, size: 3 });
      await call(tools.dashboard_card_update, {
        card: made.id,
        section: "Pinned",
      });
      await call(tools.dashboard_card_update, {
        card: made.id,
        scope: { kind: "projects" },
      });
      const { cards } = await call(tools.dashboard_card_list, {});
      await call(tools.dashboard_card_reorder, {
        ids: [
          other.id,
          ...cards
            .map((it: any) => it.id)
            .filter((id: number) => id !== other.id),
        ],
      });
      expect(await listed(made.id)).toMatchObject({
        size: 3,
        section: "Pinned",
        contentAt: shownAt,
        verified: true,
        filters: { card },
      });
    });

    it("clears the provenance on new content, the same figures included, and on a new metric", async ({
      expect,
    }) => {
      const made = await pin();
      const at = await later();
      const updated = await call(tools.dashboard_card_update, {
        card: made.id,
        filters: { card },
      });
      expect(updated).toMatchObject({ contentAt: at, verified: false });
      expect((await rows.tiles.getById(made.id)).pinnedMessageId ?? null).toBe(
        null,
      );

      const second = await pin();
      const changed = await call(tools.dashboard_card_update, {
        card: second.id,
        metric: "card",
      });
      expect(changed.verified).toBe(false);
    });

    it("answers neither the message nor its place, to anyone", async ({
      expect,
    }) => {
      const made = await pin();
      expect(JSON.stringify([made, await listed(made.id)])).not.toContain(
        messageId,
      );
      expect(await listed(made.id)).not.toHaveProperty("pinnedCardIndex");
    });

    it("takes neither from a caller", async ({ expect }) => {
      const claimed = {
        contentAt: shownAt,
        verified: true,
        pinnedMessageId: messageId,
        pinnedCardIndex: 0,
      };
      // MCP refuses a param it does not know.
      await expect(
        call(tools.dashboard_card_add, {
          metric: "card",
          filters: { card },
          ...claimed,
        }),
      ).rejects.toThrow();
      // Beside the card, or in it, they are dropped.
      const made = await call(tools.dashboard_card_add, {
        metric: "card",
        filters: { ...claimed, card: { ...card, ...claimed } },
      });
      expect(made.verified).toBe(false);
      expect(made.contentAt).not.toBe(shownAt);
      expect(made.filters).toEqual({ card });
    });

    it("reads a row from before the column as written when it was made", async ({
      expect,
    }) => {
      const made = await add(card);
      await rows.tiles.updateById(made.id, { contentAt: null });
      const row = await rows.tiles.getById(made.id);
      expect((await listed(made.id)).contentAt).toBe(row.createdAt);
    });

    it("says neither of a metric read as the board loads", async ({
      expect,
    }) => {
      const made = await call(tools.dashboard_card_add, { metric: "note" });
      expect(made).not.toHaveProperty("verified");
      expect(made).not.toHaveProperty("contentAt");
    });
  });
});
