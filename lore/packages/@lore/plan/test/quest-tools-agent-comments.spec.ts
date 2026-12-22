import { ProjectController } from "@lore/core/api";
import { Alepha } from "alepha";
import { AlephaApiUsers, UserService } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaMcp } from "alepha/mcp";
import { AlephaOrm } from "alepha/orm";
import { AlephaSecurity, currentUserAtom } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { AlephaFake } from "alepha/testing/faker";
import { describe, expect, it } from "vitest";

import { QuestCommentController, QuestController } from "../src/api/index.ts";
import { LorePlanApi } from "../src/api/index.ts";
import { QuestTools } from "../src/mcp/index.ts";
import { LorePlanMcp } from "../src/mcp/index.ts";
import { createTestBot, WorkTestEntities } from "../src/testing/index.ts";

/**
 * Over MCP the session user IS the owner's account, so an agent's comment is
 * indistinguishable from the owner's unless the row says who wrote it.
 *
 * Same identity-injection shim as `quest-tools-comments.spec.ts`.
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
  alepha.with(LorePlanMcp);

  const questTools = alepha.inject(QuestTools);
  const commentApi = alepha.inject(QuestCommentController);
  const projectApi = alepha.inject(ProjectController);
  const users = alepha.inject(UserService);
  alepha.inject(WorkTestEntities);
  await alepha.start();

  const owner = await users.createUser({ username: "owner" });
  const OWNER = owner.id;

  const asUser = <R>(userId: string, fn: () => R): R =>
    alepha.context.run(() => {
      alepha.store.set(currentUserAtom, { id: userId, roles: ["user"] });
      return fn();
    });

  // mirrors quest-tools-comments.spec.ts's own tool-execute helper
  const call = (tool: any, params: Record<string, unknown>, userId = OWNER) =>
    asUser(userId, () => tool.execute(params));

  const project = await asUser(OWNER, () =>
    projectApi.createProject({ body: { title: "Test" } }),
  );

  const quest = await call(questTools.quest_create, {
    project: project.id,
    title: "Wire the pipeline",
    description: "x",
    area: "core",
    priority: "medium",
  });

  return {
    alepha,
    questTools,
    commentApi,
    project,
    quest,
    call,
    asUser,
    OWNER,
  };
};

describe("Lore MCP: agent-authored comments", () => {
  it("stamps every comment written through quest_comment_add", async () => {
    const { questTools, quest, call } = await setup();

    const comment = await call(questTools.quest_comment_add, {
      id: quest.id,
      body: "Ran the probe; p75 is 118ms.",
    });

    expect(comment.authorKind).toBe("agent");
    // Nothing names itself unless it passes `as`.
    expect(comment.client).toBeUndefined();
  });

  it("records the client name when the agent names itself", async () => {
    const { questTools, quest, call } = await setup();

    const comment = await call(questTools.quest_comment_add, {
      id: quest.id,
      body: "Shipped as 448808eb4.",
      as: "claude-code",
    });

    expect(comment.authorKind).toBe("agent");
    expect(comment.client).toBe("claude-code");

    const res = await call(questTools.quest_get, { id: quest.id });
    expect(res.discussion[0].client).toBe("claude-code");
  });

  it("reads a comment left by lore quest comment add --as as an agent's", async () => {
    const { questTools, commentApi, quest, call, asUser, OWNER } =
      await setup();

    await asUser(OWNER, () =>
      commentApi.createQuestComment({
        params: { id: quest.id },
        body: {
          body: "Posted from a shell.",
          source: { kind: "cli", client: "claude-code" },
        },
      }),
    );

    const res = await call(questTools.quest_get, { id: quest.id });

    expect(res.discussion[0].authorKind).toBe("agent");
  });

  it("signs a bot's comment, hold, review request and request for changes (#Q5916)", async () => {
    const { alepha, questTools, commentApi, project, quest, asUser, OWNER } =
      await setup();
    const quests = alepha.inject(QuestController);
    const worker = await createTestBot(alepha, {
      projectId: project.id,
      userId: OWNER,
      bot: "worker",
    });
    const params = { id: quest.id };
    await worker.run(async () => {
      await questTools.quest_comment_add.execute({
        id: quest.id,
        body: "Started.",
        as: "claude-code",
      });
      await quests.holdQuest({ params, body: { reason: "Waiting." } });
      await quests.unholdQuest({ params });
      await quests.acceptQuest({ params });
      await quests.requestQuestReview({
        params,
        body: { message: "Please look." },
      });
      await quests.requestQuestChanges({
        params,
        body: { reason: "One more." },
      });
    });
    const read = await asUser(OWNER, () =>
      questTools.quest_get.execute({ id: quest.id }),
    );
    expect(read.discussion[0]).toMatchObject({
      author: "owner",
      authorKind: "agent",
      client: "claude-code",
      bot: { handle: "worker" },
    });
    // The bot by name, never its job.
    expect(read.discussion[0]!.bot).not.toHaveProperty("jobId");
    // While its job works a quest, the quest names the bot.
    const taken = await worker.run(() =>
      questTools.quest_create.execute({
        project: project.id,
        title: "Taken",
        description: "x",
        area: "core",
        priority: "medium",
        accept: true,
      }),
    );
    expect(
      await asUser(OWNER, () => questTools.quest_get.execute({ id: taken.id })),
    ).toMatchObject({
      agentJobId: worker.jobId,
      agentBot: { handle: "worker" },
    });

    const forged = { handle: "lore", jobId: crypto.randomUUID() };
    await asUser(OWNER, () =>
      commentApi.createQuestComment({
        params,
        body: { body: "Mine.", source: { kind: "cli", bot: forged } as never },
      }),
    );

    const rows = await asUser(OWNER, () =>
      commentApi.listQuestComments({ params, query: {} }),
    );
    expect(rows.map((row) => [row.body, row.bot?.handle])).toEqual([
      ["Started.", "worker"],
      ["Waiting.", "worker"],
      ["Please look.", "worker"],
      ["One more.", "worker"],
      ["Mine.", undefined],
    ]);
    expect(rows[0]?.bot?.jobId).toBe(worker.jobId);
    expect(rows.map((row) => row.source)).toEqual([
      { kind: "mcp", client: "claude-code" },
      { kind: "mcp" },
      { kind: "mcp" },
      { kind: "mcp" },
      { kind: "cli" },
    ]);
  });

  it("leaves a comment written through the web path unmarked", async () => {
    const { questTools, commentApi, quest, call, asUser, OWNER } =
      await setup();

    // The web client posts without `source`, which is the whole encoding of
    // "a human typed this".
    await asUser(OWNER, () =>
      commentApi.createQuestComment({
        params: { id: quest.id },
        body: { body: "Typed in the UI." },
      }),
    );
    await call(questTools.quest_comment_add, {
      id: quest.id,
      body: "Posted over MCP.",
    });

    const res = await call(questTools.quest_get, { id: quest.id });

    expect(res.discussion.map((c: any) => [c.body, c.authorKind])).toEqual([
      ["Typed in the UI.", "human"],
      ["Posted over MCP.", "agent"],
    ]);
    // `author` stays the account name on both: the account really did post
    // them, and it is still who to ask about either one.
    expect(res.discussion.map((c: any) => c.author)).toEqual([
      "owner",
      "owner",
    ]);
  });
});
