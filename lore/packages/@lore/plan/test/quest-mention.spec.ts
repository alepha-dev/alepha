import {
  LoreInboxRecipientProvider,
  MentionEvents,
  MentionNotifier,
  ProjectController,
  ProjectDeletionService,
  ProjectEventDelivery,
  projectEvents,
  ProjectMergeService,
} from "@lore/core/api";
import { comments } from "@lore/core/schemas";
import { leavingOnceSaved } from "@lore/core/testing";
import { Alepha, z } from "alepha";
import { jobExecutionEntity } from "alepha/api/jobs";
import {
  notificationInboxEntity,
  NotificationInboxRecipientProvider,
  NotificationJobs,
} from "alepha/api/notifications";
import { organizationMembers as members } from "alepha/api/organizations";
import { AdminUserController, AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaMcp } from "alepha/mcp";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity, currentUserAtom } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { describe, it } from "vitest";

import { QuestCommentController, QuestController } from "../src/api/index.ts";
import { LorePlanApi } from "../src/api/index.ts";
import { QuestTools } from "../src/mcp/index.ts";
import { LorePlanMcp } from "../src/mcp/index.ts";
import {
  createTestBot,
  createTestMemberByProjectId,
  createTestProject,
  WorkTestEntities,
} from "../src/testing/index.ts";

/**
 * The inbox is read directly rather than through the controller: the point
 * here is which rows the event produced, not how they are served.
 *
 * ⚠️ Nothing drains a queue in these tests. The push is deliberately NOT
 * `inline` - `$notification` warns against that for a send addressed to
 * somebody other than the caller, because the response time then tells the
 * caller whether the recipient exists - and the job layer's direct mode
 * processes the outbox in this same process, which is what production does
 * too.
 */
class Probe {
  members = $repository(members);
  inbox = $repository(notificationInboxEntity);
  events = $repository(projectEvents);
  executions = $repository(jobExecutionEntity);
  comments = $repository(comments);
}

const adminUser = { id: crypto.randomUUID(), roles: ["admin"] };

const userDataSchema = z.object({
  username: z.string(),
  email: z.email(),
});

const setup = async () => {
  const alepha = Alepha.create({
    env: {
      LOG_LEVEL: "error",
      SERVER_PORT: 0,
      DATABASE_URL: ":memory:",
      PUBLIC_URL: "https://lore.test",
    },
  });

  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(AlephaFake);
  alepha.with({
    provide: NotificationInboxRecipientProvider,
    use: LoreInboxRecipientProvider,
  });
  alepha.with(AlephaMcp);
  alepha.with(LorePlanApi);
  alepha.with(LorePlanMcp);

  const probe = alepha.inject(Probe);
  alepha.inject(WorkTestEntities);
  await alepha.start();

  return {
    alepha,
    probe,
    admin: alepha.inject(AdminUserController),
    projects: alepha.inject(ProjectController),
    quests: alepha.inject(QuestController),
    comments: alepha.inject(QuestCommentController),
    questTools: alepha.inject(QuestTools),
    fake: alepha.inject(FakeProvider),
    sendJobName: alepha.inject(NotificationJobs).sendNotification.name,
  };
};

/**
 * Wait for the notification outbox to settle.
 *
 * ⚠️ It sends nothing. The job layer's direct mode drains the outbox itself,
 * asynchronously, so a helper that also sent would deliver every message
 * twice - which is exactly what the first version of this did. All a test
 * needs is to stop asserting before the drain has run.
 */
const settle = async (ctx: {
  probe: { executions: { findMany: (q: any) => Promise<any[]> } };
  sendJobName: string;
}): Promise<void> => {
  const terminal = new Set(["ok", "error", "cancelled"]);
  for (let attempt = 0; attempt < 50; attempt++) {
    // A mention is a `mention` event (#Q4802): its delivery job, then the
    // notification it pushes.
    const rows = await ctx.probe.executions.findMany({
      where: {
        jobName: { inArray: [ProjectEventDelivery.JOB, ctx.sendJobName] },
      },
    });
    if (rows.every((row) => terminal.has(String(row.status)))) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("The notification outbox never settled");
};

type Ctx = Awaited<ReturnType<typeof setup>>;

const createUser = async (ctx: Ctx, username: string) => {
  const fake = ctx.fake.generate(userDataSchema);
  const response = await ctx.admin.createUser.fetch(
    { body: { ...fake, username, roles: ["user"] } },
    { user: adminUser },
  );
  return { id: response.data.id, roles: response.data.roles, username };
};

const seed = async (ctx: Ctx) => {
  const author = await createUser(ctx, "fabrice");
  const mentioned = await createUser(ctx, "nfo");
  const bystander = await createUser(ctx, "someone");

  const project = await ctx.projects.createProject.fetch(
    { body: { title: "Mention probe" } },
    { user: author },
  );
  const projectId = project.data.id;

  await createTestMemberByProjectId(ctx.alepha, projectId, mentioned.id);
  await createTestMemberByProjectId(ctx.alepha, projectId, bystander.id);
  // What joining writes (#Q4802): each member's own mention row, in-app.
  // The author's came with the project.
  const mentions = ctx.alepha.inject(MentionEvents);
  await mentions.subscribe(projectId, mentioned.id);
  await mentions.subscribe(projectId, bystander.id);

  const quest = await ctx.quests.createQuest.fetch(
    {
      body: {
        projectId,
        title: "Something to talk about",
        description: "",
        area: "ops",
        priority: "low",
      },
    },
    { user: author },
  );

  return {
    author,
    mentioned,
    bystander,
    projectId,
    questId: quest.data.shortId,
    questRowId: quest.data.id,
  };
};

/**
 * A comment the way `quest_comment_add` writes it: authored by the key's
 * owner, and stamped as written by an agent.
 */
const agentComment = (
  ctx: Ctx,
  questId: number,
  user: { id: string },
  body: string,
  client?: string,
) =>
  ctx.comments.createQuestComment.fetch(
    {
      params: { id: questId },
      body: { body, source: { kind: "mcp", client } },
    },
    { user },
  );

const comment = (
  ctx: Ctx,
  questId: number,
  user: { id: string },
  body: string,
) =>
  ctx.comments.createQuestComment.fetch(
    { params: { id: questId }, body: { body } },
    { user },
  );

describe("a mention in a quest comment", () => {
  it("reaches the member when its writer leaves at once, on a comment and on an edit (#Q6942)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const { author, mentioned, bystander, questRowId } = await seed(ctx);

    const created = await leavingOnceSaved(ctx.alepha, "comments", () =>
      ctx.comments.createQuestComment.run(
        { params: { id: questRowId }, body: { body: "@nfo have a look" } },
        { user: author },
      ),
    );
    expect(created).toBe(true);
    await settle(ctx);
    const first = await ctx.probe.inbox.findMany({});
    expect(first.map((row) => row.userId)).toEqual([mentioned.id]);

    const [row] = await ctx.probe.comments.findMany({});
    const edited = await leavingOnceSaved(ctx.alepha, "comments", () =>
      ctx.comments.updateQuestComment.run(
        { params: { id: row.id }, body: { body: "@nfo @someone have a look" } },
        { user: author },
      ),
    );
    expect(edited).toBe(true);
    await settle(ctx);
    const both = await ctx.probe.inbox.findMany({});
    expect(both.map((it) => it.userId).sort()).toEqual(
      [mentioned.id, bystander.id].sort(),
    );

    await ctx.alepha.stop();
  });

  it("files one message, with a clickable href and a readable chip", async ({
    expect,
  }) => {
    const ctx = await setup();
    const { author, mentioned, questId, projectId } = await seed(ctx);

    await comment(ctx, questId, author, "hey @nfo can you look at this");

    await settle(ctx);
    const rows = await ctx.probe.inbox.findMany({});
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      userId: mentioned.id,
      template: "lore:project-event:inbox",
      category: "notifications",
      scope: `project:${projectId}`,
      scopeLabel: "Mention probe",
    });
    expect(rows[0].title).toContain("#Q");
    expect(rows[0].href).toContain(`/quests/${questId}`);

    await ctx.alepha.stop();
  });

  /**
   * Mentioning yourself is a note to self, when you typed it.
   */
  it("never pings the author of a comment a person typed", async ({
    expect,
  }) => {
    const ctx = await setup();
    const { author, questId } = await seed(ctx);

    await comment(ctx, questId, author, "note to self: @fabrice do the thing");

    await settle(ctx);
    expect(await ctx.probe.inbox.findMany({})).toHaveLength(0);

    await ctx.alepha.stop();
  });

  /**
   * #Q2348. Over MCP the session user IS the key's owner, so under the
   * note-to-self rule an agent could reach everybody except the one person it
   * works for. `source` says an agent wrote it, and then the owner is pinged,
   * with the agent named as the writer.
   */
  it("pings the key's owner when an agent wrote the comment, naming the agent", async ({
    expect,
  }) => {
    const ctx = await setup();
    const { author, questId } = await seed(ctx);

    await agentComment(
      ctx,
      questId,
      author,
      "@fabrice which of the two shapes do you want?",
      "claude-code",
    );

    await settle(ctx);
    const rows = await ctx.probe.inbox.findMany({});
    expect(rows).toHaveLength(1);
    expect(rows[0].userId).toBe(author.id);
    expect(rows[0].title).toBe(`claude-code mentioned you in #Q${questId}`);

    await ctx.alepha.stop();
  });

  it("names a bot by its signature, whatever it calls itself, and reaches the same people (#Q5916)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const { author, mentioned, projectId, questId, questRowId } =
      await seed(ctx);
    const bot = await createTestBot(ctx.alepha, {
      projectId,
      userId: author.id,
      bot: "triager",
    });

    await bot.run(() =>
      ctx.comments.createQuestComment({
        params: { id: questRowId },
        body: {
          body: "@fabrice @nfo a decision, please",
          source: { kind: "mcp", client: "claude-code" },
        },
      }),
    );

    await settle(ctx);
    const rows = await ctx.probe.inbox.findMany({});
    expect(rows.map((row) => row.userId).sort()).toEqual(
      [author.id, mentioned.id].sort(),
    );
    for (const row of rows) {
      expect(row.title).toBe(`Triager mentioned you in #Q${questId}`);
    }

    // With no source the author stays out, as before: only the name changes.
    await bot.run(() =>
      ctx.comments.createQuestComment({
        params: { id: questRowId },
        body: { body: "@fabrice noted" },
      }),
    );
    await settle(ctx);
    expect(await ctx.probe.inbox.count()).toBe(2);

    await ctx.alepha.stop();
  });

  it("names an agent that gave no name as an agent", async ({ expect }) => {
    const ctx = await setup();
    const { author, questId } = await seed(ctx);

    await agentComment(ctx, questId, author, "@fabrice a decision, please");

    await settle(ctx);
    const rows = await ctx.probe.inbox.findMany({});
    expect(rows).toHaveLength(1);
    expect(rows[0].title).toBe(`An agent mentioned you in #Q${questId}`);

    await ctx.alepha.stop();
  });

  /**
   * There is no MCP edit tool, so an edit is typed by a person, even on a
   * comment an agent wrote.
   */
  it("never pings the author on an edit, even of an agent's comment", async ({
    expect,
  }) => {
    const ctx = await setup();
    const { author, questId } = await seed(ctx);

    const created = await agentComment(
      ctx,
      questId,
      author,
      "a note with nobody named",
      "claude-code",
    );
    await ctx.comments.updateQuestComment.fetch(
      {
        params: { id: created.data.id },
        body: { body: "a note, now for @fabrice" },
      },
      { user: author },
    );

    await settle(ctx);
    expect(await ctx.probe.inbox.findMany({})).toHaveLength(0);

    await ctx.alepha.stop();
  });

  /**
   * `quest_hold` stamps no `source` on its comment, deliberately, and still
   * has to say an agent wrote the reason: "waiting on the owner" is the case
   * where reaching them matters most.
   */
  /**
   * The same through the real tool: `quest_hold` is what sends the flag, and
   * it is reached only over MCP, as the key's owner.
   */
  it("pings the key's owner from a reason written through quest_hold", async ({
    expect,
  }) => {
    const ctx = await setup();
    const { author, questRowId } = await seed(ctx);

    await ctx.alepha.context.run(() => {
      ctx.alepha.store.set(currentUserAtom, {
        id: author.id,
        roles: author.roles,
      });
      return ctx.questTools.quest_hold.execute({
        id: questRowId,
        reason: "blocked until @fabrice picks a shape",
      });
    });

    await settle(ctx);
    const rows = await ctx.probe.inbox.findMany({});
    expect(rows).toHaveLength(1);
    expect(rows[0].userId).toBe(author.id);

    await ctx.alepha.stop();
  });

  it("pings the key's owner from a hold an agent placed, and not from one a person placed", async ({
    expect,
  }) => {
    const ctx = await setup();
    const { author, questRowId } = await seed(ctx);

    await ctx.quests.holdQuest.fetch(
      {
        params: { id: questRowId },
        body: { reason: "waiting on @fabrice to pick a shape", agent: true },
      },
      { user: author },
    );

    await settle(ctx);
    const rows = await ctx.probe.inbox.findMany({});
    expect(rows).toHaveLength(1);
    expect(rows[0].userId).toBe(author.id);
    expect(rows[0].title).toContain("An agent mentioned you in #Q");

    await ctx.quests.unholdQuest.fetch(
      { params: { id: questRowId } },
      { user: author },
    );
    await ctx.quests.holdQuest.fetch(
      {
        params: { id: questRowId },
        body: { reason: "note to self: @fabrice pick a shape" },
      },
      { user: author },
    );

    await settle(ctx);
    expect(await ctx.probe.inbox.findMany({})).toHaveLength(1);

    await ctx.alepha.stop();
  });

  it("collapses the same handle repeated in one body", async ({ expect }) => {
    const ctx = await setup();
    const { author, questId } = await seed(ctx);

    await comment(ctx, questId, author, "@nfo @nfo and once more @nfo");
    await settle(ctx);
    expect(await ctx.probe.inbox.findMany({})).toHaveLength(1);

    await ctx.alepha.stop();
  });

  /**
   * A mention is not a way to reach somebody outside the project. The roster
   * IS the member list, so this falls out of the matcher - and it is
   * asserted rather than assumed.
   */
  it("reaches nobody outside the project", async ({ expect }) => {
    const ctx = await setup();
    const { author, questId } = await seed(ctx);
    await createUser(ctx, "outsider");

    await comment(ctx, questId, author, "cc @outsider on this");

    await settle(ctx);
    expect(await ctx.probe.inbox.findMany({})).toHaveLength(0);

    await ctx.alepha.stop();
  });

  /**
   * ⚠️ The whole reason the edit path is real work rather than a copy of the
   * create path: fixing a typo elsewhere must not re-ping everyone.
   */
  it("pings only the handles an edit added", async ({ expect }) => {
    const ctx = await setup();
    const { author, bystander, questId } = await seed(ctx);

    const created = await comment(ctx, questId, author, "hi @nfo");
    await settle(ctx);
    expect(await ctx.probe.inbox.findMany({})).toHaveLength(1);

    // A typo fix that keeps the same mention pings nobody again.
    await ctx.comments.updateQuestComment.fetch(
      {
        params: { id: created.data.id },
        body: { body: "hi @nfo, sorry for the typo" },
      },
      { user: author },
    );
    await settle(ctx);
    expect(await ctx.probe.inbox.findMany({})).toHaveLength(1);

    // Adding a handle pings that one, and only that one.
    await ctx.comments.updateQuestComment.fetch(
      {
        params: { id: created.data.id },
        body: { body: "hi @nfo and @someone, sorry for the typo" },
      },
      { user: author },
    );
    await settle(ctx);
    const rows = await ctx.probe.inbox.findMany({});
    expect(rows).toHaveLength(2);
    expect(rows.filter((it) => it.userId === bystander.id)).toHaveLength(1);

    await ctx.alepha.stop();
  });

  /**
   * The four shapes the renderer holds out, held out here too: a comment
   * explaining an `@decorator` in a code span links nobody, so it must ping
   * nobody.
   */
  it("ignores a handle inside a code span", async ({ expect }) => {
    const ctx = await setup();
    const { author, questId } = await seed(ctx);

    await comment(ctx, questId, author, "the decorator is `@nfo` in that file");

    await settle(ctx);
    expect(await ctx.probe.inbox.findMany({})).toHaveLength(0);

    await ctx.alepha.stop();
  });

  /**
   * #Q2350, the production case: quest comment 527 ended a sentence with the
   * handle, the capture swallowed the full stop, and nobody was notified.
   */
  it("pings a handle that ends a sentence", async ({ expect }) => {
    const ctx = await setup();
    const { author, mentioned, questId } = await seed(ctx);

    await comment(ctx, questId, author, "this one names you, @nfo.");

    await settle(ctx);
    const rows = await ctx.probe.inbox.findMany({});
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ userId: mentioned.id });

    await ctx.alepha.stop();
  });

  it("does not treat an email address as a mention", async ({ expect }) => {
    const ctx = await setup();
    const { author, questId } = await seed(ctx);

    await comment(ctx, questId, author, "write to me@nfo.example about it");

    await settle(ctx);
    expect(await ctx.probe.inbox.findMany({})).toHaveLength(0);

    await ctx.alepha.stop();
  });

  it("saves the comment even with no mention in it", async ({ expect }) => {
    const ctx = await setup();
    const { author, questId } = await seed(ctx);

    const created = await comment(
      ctx,
      questId,
      author,
      "plain prose, no one named",
    );

    expect(created.data.body).toBe("plain prose, no one named");
    await settle(ctx);
    expect(await ctx.probe.inbox.findMany({})).toHaveLength(0);

    await ctx.alepha.stop();
  });

  it("clears the extract from the inbox and the event once the comment is deleted (#Q6194)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const { author, questId } = await seed(ctx);
    const insult = await comment(ctx, questId, author, "@nfo you fool");
    await comment(ctx, questId, author, "@nfo a kind word");
    await settle(ctx);

    await ctx.comments.deleteQuestComment.fetch(
      { params: { id: insult.data.id } },
      { user: author },
    );

    const rows = await ctx.probe.inbox.findMany({});
    expect(rows).toHaveLength(2);
    expect(rows.map((it) => it.body ?? null)).toContain(null);
    expect(rows.map((it) => it.body)).toContain("@nfo a kind word");
    const events = await ctx.probe.events.findMany({
      where: { name: { eq: "mention" } },
    });
    expect(events).toHaveLength(2);
    expect(new Set(events.map((it) => it.fields.excerpt))).toEqual(
      new Set([null, "@nfo a kind word"]),
    );

    await ctx.alepha.stop();
  });

  it("clears a message whose delivery had already read the comment when it was deleted (#Q6194)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const { author, questId } = await seed(ctx);
    const insult = await comment(ctx, questId, author, "@nfo you fool");
    await settle(ctx);
    const [event] = await ctx.probe.events.findMany({
      where: { name: { eq: "mention" } },
    });
    await ctx.comments.deleteQuestComment.fetch(
      { params: { id: insult.data.id } },
      { user: author },
    );
    await ctx.probe.inbox.deleteMany({});

    // The event as a delivery under way holds it, its extract in hand.
    expect(event!.fields.excerpt).toBe("@nfo you fool");
    await ctx.alepha
      .inject(ProjectEventDelivery)
      .deliver(event!, async (_name, fn) => await fn());
    await settle(ctx);

    const rows = await ctx.probe.inbox.findMany({});
    expect(rows).toHaveLength(1);
    expect(rows[0]!.body ?? null).toBeNull();

    await ctx.alepha.stop();
  });

  it("clears the extracts of a deleted quest's whole thread (#Q6194)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const { author, questId } = await seed(ctx);
    await comment(ctx, questId, author, "@nfo one");
    await comment(ctx, questId, author, "@nfo two");
    await settle(ctx);

    await ctx.quests.deleteQuest.fetch(
      { params: { id: questId } },
      { user: author },
    );

    const rows = await ctx.probe.inbox.findMany({});
    expect(rows.map((it) => it.body ?? null)).toEqual([null, null]);

    await ctx.alepha.stop();
  });

  it("clears the extracts of a deleted project's comments, and no other project's (#Q6220)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const { author, mentioned, projectId, questId } = await seed(ctx);
    await comment(ctx, questId, author, "@nfo one");
    await comment(ctx, questId, author, "@nfo two");
    const other = await ctx.projects.createProject.fetch(
      { body: { title: "Kept" } },
      { user: author },
    );
    await ctx.alepha
      .inject(MentionEvents)
      .subscribe(other.data.id, mentioned.id);
    await createTestMemberByProjectId(ctx.alepha, other.data.id, mentioned.id);
    await ctx.alepha.inject(MentionEvents).emit({
      projectId: other.data.id,
      projectTitle: "Kept",
      memberId: mentioned.id,
      authorId: author.id,
      authorName: "Fabrice",
      agent: false,
      reference: "#Q1",
      title: "A quest",
      href: "/kept/quests/1",
      excerpt: "@nfo kept",
      source: "comment:999",
    });
    await settle(ctx);

    await ctx.projects.deleteProjectById.fetch(
      { params: { id: projectId } },
      { user: author },
    );

    const rows = await ctx.probe.inbox.findMany({});
    expect(rows).toHaveLength(3);
    expect(rows.map((it) => it.body).filter(Boolean)).toEqual(["@nfo kept"]);
    const events = await ctx.probe.events.findMany({
      where: { name: { eq: "mention" } },
    });
    expect(events).toHaveLength(3);
    expect(events.map((it) => it.fields.excerpt).filter(Boolean)).toEqual([
      "@nfo kept",
    ]);

    await ctx.alepha.stop();
  });

  it("follows a merged project's comments: kept when the emptied source goes, cleared with the target (#Q6220)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const { author, projectId, questId } = await seed(ctx);
    const target = await createTestProject(ctx.alepha);
    await comment(ctx, questId, author, "@nfo merged");
    await settle(ctx);
    const bodies = async () =>
      (await ctx.probe.inbox.findMany({})).map((it) => it.body ?? null);

    await ctx.alepha.inject(ProjectMergeService).merge(projectId, target.id);
    const deletion = ctx.alepha.inject(ProjectDeletionService);
    await deletion.deleteProject(projectId);
    expect(await bodies()).toEqual(["@nfo merged"]);

    await deletion.deleteProject(target.id);
    expect(await bodies()).toEqual([null]);

    await ctx.alepha.stop();
  });

  it("clears the extract of a comment deleted while its mentions were being recorded (#Q6194)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const { author, projectId } = await seed(ctx);

    // The comment is already gone when its last mention is recorded.
    await ctx.alepha.inject(MentionNotifier).notify({
      subject: {
        projectId,
        projectTitle: "Mention probe",
        reference: "#Q1",
        title: "A quest",
        href: "/mention-probe/quests/1",
      },
      authorId: author.id,
      commentId: 999_999,
      body: "@nfo you fool",
    });
    await settle(ctx);

    const events = await ctx.probe.events.findMany({
      where: { name: { eq: "mention" } },
    });
    expect(events.map((it) => it.fields.excerpt)).toEqual([null]);
    const rows = await ctx.probe.inbox.findMany({});
    expect(rows.map((it) => it.body ?? null)).toEqual([null]);

    await ctx.alepha.stop();
  });

  it("keeps the body of a message that had files and no words (#Q6194)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const { author, mentioned, projectId } = await seed(ctx);

    await ctx.alepha.inject(MentionEvents).emit({
      projectId,
      projectTitle: "Mention probe",
      memberId: mentioned.id,
      authorId: author.id,
      authorName: "Fabrice",
      agent: false,
      reference: "Fabrice",
      title: "Fabrice",
      href: "/mention-probe/chat/dm",
      excerpt: "",
      source: "chat-message:1",
    });
    await settle(ctx);

    const rows = await ctx.probe.inbox.findMany({});
    expect(rows.map((it) => it.body ?? null)).toEqual(["Fabrice"]);

    await ctx.alepha.stop();
  });
});
