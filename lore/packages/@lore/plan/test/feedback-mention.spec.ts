import {
  LoreInboxRecipientProvider,
  MentionEvents,
  ProjectController,
  ProjectEventDelivery,
} from "@lore/core/api";
import { leavingOnceSaved } from "@lore/core/testing";
import { Alepha } from "alepha";
import { jobExecutionEntity } from "alepha/api/jobs";
import {
  notificationInboxEntity,
  NotificationInboxRecipientProvider,
  NotificationJobs,
} from "alepha/api/notifications";
import { organizationMembers as members } from "alepha/api/organizations";
import { AlephaApiUsers, UserService } from "alepha/api/users";
import { AlephaEmail, MemoryEmailProvider } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity, currentUserAtom } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { AlephaFake } from "alepha/testing/faker";
import { describe, it } from "vitest";

import {
  FeedbackCommentController,
  FeedbackController,
} from "../src/api/index.ts";
import { LorePlanApi } from "../src/api/index.ts";
import { createTestMemberByProjectId } from "../src/testing/index.ts";

class Probe {
  members = $repository(members);
  inbox = $repository(notificationInboxEntity);
  executions = $repository(jobExecutionEntity);
}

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
  alepha.with(LorePlanApi);

  const probe = alepha.inject(Probe);
  const feedbackApi = alepha.inject(FeedbackController);
  const commentApi = alepha.inject(FeedbackCommentController);
  const projectApi = alepha.inject(ProjectController);
  const users = alepha.inject(UserService);
  await alepha.start();

  const owner = await users.createUser({
    username: "owner",
    roles: ["user"],
    email: "Owner@Example.com",
  });
  const member = await users.createUser({
    username: "teammate",
    roles: ["user"],
    email: "teammate@example.com",
  });
  const reporter = await users.createUser({
    username: "reporter",
    roles: ["user"],
    email: "reporter@example.com",
  });

  const asUser = <R>(userId: string, fn: () => R): R =>
    alepha.context.run(() => {
      alepha.store.set(currentUserAtom, { id: userId, roles: ["user"] });
      return fn();
    });

  const project = await asUser(owner.id, () =>
    projectApi.createProject({
      body: {
        title: "Feedback probe",
        capabilities: [{ key: "plan", options: { feedback: true } }],
      },
    }),
  );
  await createTestMemberByProjectId(alepha, project.id, member.id);
  // What joining writes (#Q4802); the owner's came with the project.
  await alepha.inject(MentionEvents).subscribe(project.id, member.id);

  const report = (title: string, reporterId: string) =>
    asUser(reporterId, () =>
      feedbackApi.submitFeedback({
        params: { projectId: project.id },
        body: { title, description: "x" },
      }),
    );

  const sendJobName = alepha.inject(NotificationJobs).sendNotification.name;

  /**
   * Wait for the outbox to settle.
   *
   * ⚠️ It does NOT send anything. The job layer's direct mode drains the
   * outbox itself, asynchronously - so a helper that also sent would deliver
   * every message twice, which is exactly what the first version of this did.
   * The only thing a test needs is to stop asserting before the drain has
   * run, and that is what this waits for.
   */
  const deliver = async () => {
    const terminal = new Set(["ok", "error", "cancelled"]);
    for (let attempt = 0; attempt < 50; attempt++) {
      // A mention is a `mention` event (#Q4802): its delivery job, then
      // the notification it pushes.
      const rows = await probe.executions.findMany({
        where: {
          jobName: { inArray: [ProjectEventDelivery.JOB, sendJobName] },
        },
      });
      if (rows.every((row) => terminal.has(String(row.status)))) return;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error("The notification outbox never settled");
  };

  return {
    alepha,
    probe,
    deliver,
    feedbackApi,
    mail: alepha.inject(MemoryEmailProvider),
    commentApi,
    asUser,
    report,
    project,
    owner,
    member,
    reporter,
  };
};

/**
 * The inbox items a mention filed: the `mention` event's in-app message.
 */
const mentionsIn = async (ctx: {
  probe: { inbox: { findMany: (q: object) => Promise<any[]> } };
}) =>
  (
    await ctx.probe.inbox.findMany({
      where: { template: { eq: "lore:project-event:inbox" } },
    })
  ).filter((row) => / mentioned you in /.test(row.title));

describe("a mention in a feedback comment", () => {
  it("reaches the member when its writer leaves at once (#Q6942)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const item = await ctx.report("It crashes", ctx.reporter.id);

    const left = await leavingOnceSaved(ctx.alepha, "comments", () =>
      ctx.commentApi.createFeedbackComment.run(
        {
          params: { id: item.id },
          body: { body: "@teammate can you reproduce this" },
        },
        { user: { id: ctx.owner.id, roles: ["user"] } },
      ),
    );
    expect(left).toBe(true);
    await ctx.deliver();

    const rows = await mentionsIn(ctx);
    expect(rows.map((row) => row.userId)).toEqual([ctx.member.id]);

    await ctx.alepha.stop();
  });

  it("reaches the member a member named", async ({ expect }) => {
    const ctx = await setup();
    const item = await ctx.report("It crashes", ctx.reporter.id);

    await ctx.asUser(ctx.owner.id, () =>
      ctx.commentApi.createFeedbackComment({
        params: { id: item.id },
        body: { body: "@teammate can you reproduce this" },
      }),
    );

    await ctx.deliver();

    const rows = await mentionsIn(ctx);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      userId: ctx.member.id,
      template: "lore:project-event:inbox",
      scope: `project:${ctx.project.id}`,
      scopeLabel: "Feedback probe",
    });
    // ⚠️ `P`, not `F`. Feedback kept `P` from its Petitions days; `F` is the
    // folio, and hand-building the string is the only way to get it wrong.
    expect(rows[0].title).toMatch(/#P\d+/);
    // `?feedback=`, the one address the inbox opens a report from.
    expect(rows[0].href).toMatch(/\/feedback\?feedback=\d+$/);

    await ctx.alepha.stop();
  });

  /**
   * ⚠️ The owner's ruling, and the assertion that keeps it: an outsider
   * never pings anyone. The gate is on the AUTHOR, not on the handle - a
   * non-member's `@owner` matches a real member and is still dropped, and a
   * spec gating the other way round looks identical until somebody tests it.
   */
  it("reaches nobody when the author is not a member", async ({ expect }) => {
    const ctx = await setup();
    const item = await ctx.report("It crashes", ctx.reporter.id);

    await ctx.asUser(ctx.reporter.id, () =>
      ctx.commentApi.createFeedbackComment({
        params: { id: item.id },
        body: { body: "@owner @teammate please look" },
      }),
    );

    await ctx.deliver();

    expect(await ctx.probe.inbox.findMany({})).toHaveLength(0);

    await ctx.alepha.stop();
  });

  /**
   * ⚠️ `loadReadable` takes the reporter branch FIRST, so a member who filed
   * feedback on their own project returns through it. Inferring "not a
   * member" from that branch would silence the owner's own mentions on their
   * own item - the case most likely to be typed and least likely to be
   * tested.
   */
  it("reaches somebody when the reporter is also a member", async ({
    expect,
  }) => {
    const ctx = await setup();
    const item = await ctx.report("I found it myself", ctx.owner.id);

    await ctx.asUser(ctx.owner.id, () =>
      ctx.commentApi.createFeedbackComment({
        params: { id: item.id },
        body: { body: "@teammate this one is mine" },
      }),
    );

    await ctx.deliver();

    const rows = await ctx.probe.inbox.findMany({});
    expect(rows).toHaveLength(1);
    expect(rows[0].userId).toBe(ctx.member.id);

    await ctx.alepha.stop();
  });

  it("never pings the author of a comment a person typed, here as on a quest", async ({
    expect,
  }) => {
    const ctx = await setup();
    const item = await ctx.report("It crashes", ctx.reporter.id);

    await ctx.asUser(ctx.owner.id, () =>
      ctx.commentApi.createFeedbackComment({
        params: { id: item.id },
        body: { body: "note to self @owner" },
      }),
    );

    await ctx.deliver();

    expect(await mentionsIn(ctx)).toHaveLength(0);

    await ctx.alepha.stop();
  });

  /**
   * #Q2348: `feedback_comment_add` stamps `source`, and an agent writing as
   * the key's owner may reach that owner.
   */
  it("pings the key's owner when an agent wrote the comment", async ({
    expect,
  }) => {
    const ctx = await setup();
    const item = await ctx.report("It crashes", ctx.reporter.id);

    await ctx.asUser(ctx.owner.id, () =>
      ctx.commentApi.createFeedbackComment({
        params: { id: item.id },
        body: {
          body: "@owner reproduced on Safari only, should I file a quest?",
          source: { kind: "mcp", client: "claude-code" },
        },
      }),
    );

    await ctx.deliver();

    const rows = await mentionsIn(ctx);
    expect(rows).toHaveLength(1);
    expect(rows[0].userId).toBe(ctx.owner.id);
    expect(rows[0].title).toContain("claude-code mentioned you in #P");

    await ctx.alepha.stop();
  });

  it("holds out a handle in a code span, here as on a quest", async ({
    expect,
  }) => {
    const ctx = await setup();
    const item = await ctx.report("It crashes", ctx.reporter.id);

    await ctx.asUser(ctx.owner.id, () =>
      ctx.commentApi.createFeedbackComment({
        params: { id: item.id },
        body: { body: "the stack says `@teammate` somewhere" },
      }),
    );

    await ctx.deliver();

    expect(await mentionsIn(ctx)).toHaveLength(0);

    await ctx.alepha.stop();
  });
});

/**
 * #Q4802: a reporter is told nothing by Lore unless a subscription says so.
 * Accept, reject and an answer used to push straight to their address,
 * with no setting and no way out.
 */
describe("the reporter of a feedback item", () => {
  it("receives nothing on accept, reject or comment without a subscription", async ({
    expect,
  }) => {
    const ctx = await setup();
    const accepted = await ctx.report("It crashes", ctx.reporter.id);
    const rejected = await ctx.report("Add dark mode", ctx.reporter.id);

    await ctx.asUser(ctx.owner.id, async () => {
      await ctx.feedbackApi.acceptFeedback({
        params: { projectId: ctx.project.id, feedbackId: accepted.id },
      });
      await ctx.feedbackApi.rejectFeedback({
        params: { projectId: ctx.project.id, feedbackId: rejected.id },
      });
      await ctx.commentApi.createFeedbackComment({
        params: { id: accepted.id },
        body: { body: "Thanks, we reproduced it." },
      });
    });
    await ctx.deliver();

    expect(
      await ctx.probe.inbox.findMany({
        where: { userId: { eq: ctx.reporter.id } },
      }),
    ).toHaveLength(0);
    expect(
      ctx.mail.records.filter((it) => it.to === "reporter@example.com"),
    ).toHaveLength(0);

    await ctx.alepha.stop();
  });
});
