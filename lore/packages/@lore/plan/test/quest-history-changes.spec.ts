import { ProjectController } from "@lore/core/api";
import { Alepha, z } from "alepha";
import { AdminUserController, AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { afterEach, beforeEach, describe, it } from "vitest";

import { QuestController } from "../src/api/index.ts";
import { LorePlanApi } from "../src/api/index.ts";

const adminUser = { id: crypto.randomUUID(), roles: ["admin"] };

const userDataSchema = z.object({
  username: z.string(),
  email: z.email(),
});

/**
 * What an `updated` history row now records (quest #1318, feedback #2004).
 *
 * Every mutation used to write one bare `updated`, so uploading an attachment
 * and renaming a quest produced the same "updated the quest" line and two
 * unrelated edits were indistinguishable in the feed.
 *
 * ⚠️ The description of that quest says the rows "already know which fields
 * moved". They did not: the history entry had `action`, `objectiveId`,
 * `targetUserId` and `column`, and nothing about fields. `changes` is new.
 */
describe("quest history records what changed", () => {
  let ctx: Awaited<ReturnType<typeof setup>>;

  const setup = async () => {
    const alepha = Alepha.create({
      env: { LOG_LEVEL: "error", SERVER_PORT: 0, DATABASE_URL: ":memory:" },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(AlephaFake);
    alepha.with(LorePlanApi);
    await alepha.start();

    const admin = alepha.inject(AdminUserController);
    const projects = alepha.inject(ProjectController);
    const quests = alepha.inject(QuestController);
    const fake = alepha.inject(FakeProvider);

    const created = await admin.createUser.fetch(
      { body: { ...fake.generate(userDataSchema), roles: ["user"] } },
      { user: adminUser },
    );
    const owner = { id: created.data.id, roles: created.data.roles };

    const project = await projects.createProject.fetch(
      { body: { title: "History probe" } },
      { user: owner },
    );

    const quest = await quests.createQuest.fetch(
      {
        body: {
          title: "Original title",
          description: "<p>before</p>",
          area: "core",
          priority: "medium",
          projectId: project.data.id,
          objectives: [],
          tags: ["alpha"],
        },
      },
      { user: owner },
    );

    /**
     * Applies one patch and returns the `changes` of the row it produced.
     */
    const edit = async (body: Record<string, unknown>) => {
      const before = await quests.getQuestById.fetch(
        { params: { id: quest.data.id } },
        { user: owner },
      );
      const after = await quests.updateQuestById.fetch(
        {
          params: { id: quest.data.id },
          body: { expectedUpdatedAt: before.data.updatedAt, ...body },
        },
        { user: owner },
      );
      const history = after.data.history;
      return history[history.length - 1]?.changes ?? [];
    };

    /**
     * Applies one patch and returns what its answer says it changed.
     */
    const update = async (body: Record<string, unknown>) => {
      const after = await quests.updateQuestById.fetch(
        { params: { id: quest.data.id }, body },
        { user: owner },
      );
      return after.data;
    };

    return { alepha, edit, update, quests, owner, quest: quest.data };
  };

  beforeEach(async () => {
    ctx = await setup();
  });

  afterEach(async () => {
    await ctx.alepha.stop();
  });

  it("names a priority change with both values", async ({ expect }) => {
    expect(await ctx.edit({ priority: "high" })).toContainEqual({
      field: "priority",
      from: "medium",
      to: "high",
    });
  });

  it("names the area a quest moved to", async ({ expect }) => {
    expect(await ctx.edit({ area: "lore/quests" })).toContainEqual({
      field: "area",
      from: "core",
      to: "lore/quests",
    });
  });

  it("keeps the OLD title, since the new one is the heading above the feed", async ({
    expect,
  }) => {
    expect(await ctx.edit({ title: "Renamed" })).toContainEqual({
      field: "title",
      from: "Original title",
    });
  });

  it("records a description edit with no values", async ({ expect }) => {
    // A markdown diff is unreadable in a one-line feed entry, and "edited the
    // description" is the honest whole of it.
    expect(await ctx.edit({ description: "<p>after</p>" })).toContainEqual({
      field: "description",
    });
  });

  it("splits a tag change into what was added and what was removed", async ({
    expect,
  }) => {
    const changes = await ctx.edit({ tags: ["beta", "gamma"] });
    expect(changes).toContainEqual({ field: "tags", to: "beta, gamma" });
    expect(changes).toContainEqual({ field: "tags", from: "alpha" });
  });

  it("records every field a single save moved", async ({ expect }) => {
    const changes = await ctx.edit({
      priority: "low",
      area: "lore/ui",
      title: "Both at once",
    });
    expect(changes.map((change) => change.field).sort()).toEqual([
      "area",
      "priority",
      "title",
    ]);
  });

  it("writes no change for a save that moved nothing", async ({ expect }) => {
    // The row is still written - somebody did press save - but it carries no
    // claim about a field, so the feed falls back to the generic line rather
    // than inventing one.
    expect(await ctx.edit({ priority: "medium" })).toEqual([]);
  });

  it("does not report the bookkeeping fields as changes", async ({
    expect,
  }) => {
    // `attachments` is rewritten on every save to fold in images embedded in
    // the markdown, so a diff that trusted the patch would report an
    // attachment change on an edit that touched none.
    const changes = await ctx.edit({ description: "<p>no images</p>" });
    expect(changes.map((change) => change.field)).toEqual(["description"]);
  });

  describe("in the update's own answer (#Q6591)", () => {
    it("tells both titles, and how many lines the description gained and lost", async ({
      expect,
    }) => {
      await ctx.update({ description: "one\ntwo\n\nthree" });
      const updated = await ctx.update({
        title: "Renamed",
        priority: "high",
        description: "one\n\nthree\nfour\nfive",
      });
      expect(updated.metadata.changes).toEqual([
        { field: "priority", from: "medium", to: "high" },
        { field: "title", from: "Original title", to: "Renamed" },
        { field: "description", added: 2, removed: 1 },
      ]);
      // The feed keeps its own words.
      expect(updated.history.at(-1)?.changes).toContainEqual({
        field: "title",
        from: "Original title",
      });
    });

    it("names the only objective that moved, and counts several", async ({
      expect,
    }) => {
      const changed = async (
        objectives: Array<{ id?: number; title: string; completed: boolean }>,
      ) => {
        const { objectives: after, metadata } = await ctx.update({
          objectives,
        });
        return { after, changes: metadata.changes };
      };
      const one = await changed([{ title: "A", completed: false }]);
      expect(one.changes).toEqual([{ field: "objectives", to: "A", added: 1 }]);
      const same = await changed(one.after);
      expect(same.changes).toEqual([]);
      const reworded = await changed([{ ...one.after[0]!, title: "A better" }]);
      expect(reworded.changes).toEqual([
        { field: "objectives", from: "A", to: "A better" },
      ]);
      const swapped = await changed([
        { title: "B", completed: false },
        { title: "C", completed: false },
      ]);
      expect(swapped.changes).toEqual([
        { field: "objectives", added: 2, removed: 1 },
      ]);
    });

    it("says nothing changed when nothing did, and a plain read never says", async ({
      expect,
    }) => {
      const updated = await ctx.update({ priority: "medium" });
      expect(updated.metadata.changes).toEqual([]);
      const read = await ctx.quests.getQuestById.fetch(
        { params: { id: ctx.quest.id } },
        { user: ctx.owner },
      );
      expect(read.data.metadata.changes).toBeUndefined();
    });
  });
});
