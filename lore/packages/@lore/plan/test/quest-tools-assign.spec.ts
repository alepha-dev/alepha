import { ProjectController } from "@lore/core/api";
import { ProjectTools } from "@lore/core/mcp";
import { LoreCoreMcp } from "@lore/core/mcp";
import { Alepha } from "alepha";
import { AlephaApiUsers, UserService } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaMcp } from "alepha/mcp";
import { AlephaOrm } from "alepha/orm";
import { AlephaSecurity, currentUserAtom } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { AlephaFake } from "alepha/testing/faker";
import { describe, expect, it } from "vitest";

import { QuestController } from "../src/api/index.ts";
import { LorePlanApi } from "../src/api/index.ts";
import { QuestTools } from "../src/mcp/index.ts";
import { LorePlanMcp } from "../src/mcp/index.ts";
import { createTestMemberByProjectId } from "../src/testing/index.ts";

/**
 * `quest_assign`, `quest_create`'s `assignee` and `project_info`'s members
 * (#Q4819): an agent hands a quest to a member by the handle `project_info`
 * lists, and assigning starts nothing.
 */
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
  alepha.with(AlephaMcp);
  alepha.with(LorePlanApi);
  alepha.with(LoreCoreMcp);
  alepha.with(LorePlanMcp);

  const questTools = alepha.inject(QuestTools);
  const projectTools = alepha.inject(ProjectTools);
  const questApi = alepha.inject(QuestController);
  const projectApi = alepha.inject(ProjectController);
  const users = alepha.inject(UserService);
  await alepha.start();

  const owner = await users.createUser({ username: "owner" });
  const alice = await users.createUser({ username: "alice" });
  const vera = await users.createUser({ username: "vera" });

  const asUser = <R>(userId: string, fn: () => R): R =>
    alepha.context.run(() => {
      alepha.store.set(currentUserAtom, { id: userId, roles: ["user"] });
      return fn();
    });

  const call = (
    tool: any,
    params: Record<string, unknown>,
    userId = owner.id,
  ) => asUser(userId, () => tool.execute(params));

  const project = await asUser(owner.id, () =>
    projectApi.createProject({ body: { title: "Test" } }),
  );
  await createTestMemberByProjectId(alepha, project.id, alice.id);
  await createTestMemberByProjectId(alepha, project.id, vera.id, {
    rank: "viewer",
  });

  const create = (params: Record<string, unknown> = {}) =>
    call(questTools.quest_create, {
      project: project.id,
      title: "Wire the pipeline",
      description: "x",
      area: "core",
      priority: "medium",
      ...params,
    });

  const read = (id: number) =>
    asUser(owner.id, () => questApi.getQuestById({ params: { id } }));

  return {
    questTools,
    projectTools,
    project,
    owner,
    alice,
    vera,
    call,
    create,
    read,
  };
};

describe("Lore MCP: quest_assign (#Q4819)", () => {
  it("assigns a todo quest by handle, and it stays todo", async () => {
    const ctx = await setup();
    const quest = await ctx.create();

    const result = await ctx.call(ctx.questTools.quest_assign, {
      id: quest.id,
      user: "@alice",
    });

    expect(result).toMatchObject({
      id: quest.id,
      status: "todo",
      assignee: "alice",
    });
    const after = await ctx.read(quest.id);
    expect(after.acceptedBy).toBe(ctx.alice.id);
    expect(after.acceptedAt).toBeFalsy();
  });

  it("takes a user id too, and the caller themself", async () => {
    const ctx = await setup();
    const quest = await ctx.create();

    await ctx.call(ctx.questTools.quest_assign, {
      id: quest.id,
      user: ctx.owner.id,
    });

    expect((await ctx.read(quest.id)).acceptedBy).toBe(ctx.owner.id);
  });

  it("assigns a draft, which stays a draft", async () => {
    const ctx = await setup();
    const quest = await ctx.create({ draft: true });

    const result = await ctx.call(ctx.questTools.quest_assign, {
      id: quest.id,
      user: "alice",
    });

    expect(result.status).toBe("draft");
  });

  it("refuses a handle that names nobody, listing who can be assigned", async () => {
    const ctx = await setup();
    const quest = await ctx.create();

    await expect(
      ctx.call(ctx.questTools.quest_assign, { id: quest.id, user: "bob" }),
    ).rejects.toThrow(/No member of this project is named bob.*alice/);
  });

  it("refuses a viewer, whose rank cannot work quests", async () => {
    const ctx = await setup();
    const quest = await ctx.create();

    await expect(
      ctx.call(ctx.questTools.quest_assign, { id: quest.id, user: "vera" }),
    ).rejects.toThrow("cannot work on quests");
  });

  it("quest_accept refuses a quest assigned to somebody else, naming them", async () => {
    const ctx = await setup();
    const quest = await ctx.create();
    await ctx.call(ctx.questTools.quest_assign, {
      id: quest.id,
      user: "alice",
    });

    await expect(
      ctx.call(ctx.questTools.quest_accept, { id: quest.id }),
    ).rejects.toThrow("@alice");
    // Alice starts it herself.
    const started = await ctx.call(
      ctx.questTools.quest_accept,
      { id: quest.id },
      ctx.alice.id,
    );
    expect(started.acceptedAt).toBeTruthy();
  });

  it("quest_unassign with keepAssignee stops a quest and keeps its assignee", async () => {
    const ctx = await setup();
    const quest = await ctx.create({ accept: true });

    await ctx.call(ctx.questTools.quest_unassign, {
      id: quest.id,
      keepAssignee: true,
    });

    const after = await ctx.read(quest.id);
    expect(after.acceptedBy).toBe(ctx.owner.id);
    expect(after.acceptedAt).toBeFalsy();
  });
});

describe("Lore MCP: quest_list and quest_get by assignee (#Q4822)", () => {
  it("filters by me, none, a handle and an id, and names each row's assignee", async () => {
    const ctx = await setup();
    const hers = await ctx.create({ title: "Hers" });
    const mine = await ctx.create({ title: "Mine" });
    const free = await ctx.create({ title: "Free" });
    await ctx.call(ctx.questTools.quest_assign, { id: hers.id, user: "alice" });
    await ctx.call(ctx.questTools.quest_assign, { id: mine.id, user: "owner" });

    const titles = async (assignee?: string) =>
      (
        await ctx.call(ctx.questTools.quest_list, {
          project: ctx.project.id,
          ...(assignee ? { assignee } : {}),
        })
      ).quests
        .map((quest: any) => quest.title)
        .sort();

    expect(await titles("alice")).toEqual(["Hers"]);
    expect(await titles("@alice")).toEqual(["Hers"]);
    expect(await titles(ctx.alice.id)).toEqual(["Hers"]);
    expect(await titles("me")).toEqual(["Mine"]);
    expect(await titles("none")).toEqual(["Free"]);
    await expect(titles("bob")).rejects.toThrow(
      "No member of this project is named bob",
    );

    const rows = (
      await ctx.call(ctx.questTools.quest_list, { project: ctx.project.id })
    ).quests;
    const row = rows.find((quest: any) => quest.id === hers.id);
    expect(row).toMatchObject({ status: "todo", assignee: "alice" });
    expect(row.assignedAt).toBeTruthy();
    expect(
      rows.find((quest: any) => quest.id === free.id).assignee,
    ).toBeUndefined();

    const got = await ctx.call(ctx.questTools.quest_get, { id: hers.id });
    expect(got.assignee).toBe("alice");
    expect(got.assignedAt).toBeTruthy();
    // Started, it waits no more.
    await ctx.call(ctx.questTools.quest_accept, { id: hers.id }, ctx.alice.id);
    expect(
      (await ctx.call(ctx.questTools.quest_get, { id: hers.id })).assignedAt,
    ).toBeUndefined();
  });
});

describe("Lore MCP: quest_create's assignee (#Q4819)", () => {
  it("files the quest assigned, as todo", async () => {
    const ctx = await setup();

    const created = await ctx.create({ assignee: "alice" });

    expect(created.assignee).toBe("alice");
    const after = await ctx.read(created.id);
    expect(after.acceptedBy).toBe(ctx.alice.id);
    expect(after.acceptedAt).toBeFalsy();
  });

  it("refuses an unknown handle with nothing written", async () => {
    const ctx = await setup();

    await expect(ctx.create({ assignee: "bob" })).rejects.toThrow(
      "No member of this project is named bob",
    );
    const list = await ctx.call(ctx.questTools.quest_list, {
      project: ctx.project.id,
    });
    expect(JSON.stringify(list)).not.toContain("Wire the pipeline");
  });

  it("refuses accept beside an assignee, whoever it names, as the CLI does", async () => {
    const ctx = await setup();

    await expect(
      ctx.create({ assignee: "alice", accept: true }),
    ).rejects.toThrow("only its assignee starts a quest");
    await expect(
      ctx.create({ assignee: "owner", accept: true }),
    ).rejects.toThrow("Drop assignee or accept");
  });
});

describe("Lore MCP: project_info's members (#Q4819)", () => {
  it("lists each member's handle and whether a quest can be assigned to them", async () => {
    const ctx = await setup();

    const info = await ctx.call(ctx.projectTools.project_info, {
      project: ctx.project.id,
    });

    const byHandle = Object.fromEntries(
      info.members.map((member: any) => [member.username, member.assignable]),
    );
    expect(byHandle).toEqual({ owner: true, alice: true, vera: false });
  });
});

describe("Lore MCP: activeQuests tells started from assigned (#Q4824)", () => {
  it("marks a quest assigned to the caller and not started", async () => {
    const ctx = await setup();
    const planned = await ctx.create({ title: "Planned" });
    await ctx.call(ctx.questTools.quest_assign, {
      id: planned.id,
      user: ctx.owner.id,
    });
    const started = await ctx.create({ title: "Started" });
    await ctx.call(ctx.questTools.quest_accept, { id: started.id });

    const info = await ctx.call(ctx.projectTools.project_info, {
      project: ctx.project.id,
    });

    const byTitle = Object.fromEntries(
      info.activeQuests.map((quest: any) => [quest.title, quest.started]),
    );
    expect(byTitle).toEqual({ Planned: false, Started: true });
  });
});
