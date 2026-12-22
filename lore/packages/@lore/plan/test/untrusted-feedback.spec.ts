import { ProjectController, ProjectSecurityService } from "@lore/core/api";
import { createTestMemberByProjectId } from "@lore/core/testing";
import { Alepha, z } from "alepha";
import { audits } from "alepha/api/audits";
import {
  InvitationService,
  organizationInvitations,
} from "alepha/api/organizations";
import { AdminUserController, AlephaApiUsers, users } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaOrm } from "alepha/orm";
import { $repository } from "alepha/orm";
import { AlephaSecurity, type UserAccountToken } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { afterEach, beforeEach, describe, it } from "vitest";

import { FeedbackController, QuestController } from "../src/api/index.ts";
import { LorePlanApi } from "../src/api/index.ts";
import {
  feedback,
  feedbackTrustedReporters,
  quests,
} from "../src/schemas/index.ts";

const adminUser = { id: crypto.randomUUID(), roles: ["admin"] };

const userDataSchema = z.object({
  username: z.string(),
  email: z.email(),
});

interface TestContext {
  alepha: Alepha;
  adminUserController: AdminUserController;
  projectController: ProjectController;
  feedbackController: FeedbackController;
  fakeProvider: FakeProvider;
}

const setup = async (): Promise<TestContext> => {
  const alepha = Alepha.create({
    env: {
      LOG_LEVEL: "error",
      SERVER_PORT: 0,
      DATABASE_URL: ":memory:",
    },
  });

  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(AlephaFake);
  alepha.with(LorePlanApi);
  alepha.inject(Rows);

  await alepha.start();

  return {
    alepha,
    adminUserController: alepha.inject(AdminUserController),
    projectController: alepha.inject(ProjectController),
    feedbackController: alepha.inject(FeedbackController),
    fakeProvider: alepha.inject(FakeProvider),
  };
};

const createTestUser = async (
  ctx: TestContext,
): Promise<{ id: string; roles: string[] }> => {
  const fakeUser = ctx.fakeProvider.generate(userDataSchema);
  const response = await ctx.adminUserController.createUser.fetch(
    { body: { ...fakeUser, roles: ["user"] } },
    { user: adminUser },
  );
  return { id: response.data.id, roles: response.data.roles };
};

const createProject = async (
  ctx: TestContext,
  user: { id: string; roles: string[] },
  title = "Untrusted Test",
): Promise<number> => {
  const created = await ctx.projectController.createProject.fetch(
    {
      body: {
        title,
        capabilities: [{ key: "plan" as const, options: { feedback: true } }],
      },
    },
    { user },
  );
  return created.data.id;
};

const submit = (
  ctx: TestContext,
  projectId: number,
  user: { id: string; roles: string[] },
  n: number,
) =>
  ctx.feedbackController.submitFeedback.fetch(
    {
      params: { projectId },
      body: { title: `Bug ${n}`, description: "Something broke" },
    },
    { user },
  );

class Rows {
  feedback = $repository(feedback);
  quests = $repository(quests);
  trustedReporters = $repository(feedbackTrustedReporters);
  audits = $repository(audits);
  invitations = $repository(organizationInvitations);
  users = $repository(users);
}

/**
 * Feedback written outside the team is marked untrusted at submit, never
 * cleared, and the marker reaches the quest born of it (#Q3987). A member
 * trusts it by hand, from a signed-in session only (#Q4216).
 */
describe("untrusted feedback", () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await setup();
  });

  afterEach(async () => {
    await ctx.alepha.stop();
  });

  const rowOf = (id: number) =>
    ctx.alepha.inject(Rows).feedback.getOne({ where: { id: { eq: id } } });

  it("marks a non-member's feedback untrusted and a member's trusted", async ({
    expect,
  }) => {
    const owner = await createTestUser(ctx);
    const outsider = await createTestUser(ctx);
    const projectId = await createProject(ctx, owner);

    const theirs = await submit(ctx, projectId, outsider, 1);
    const ours = await submit(ctx, projectId, owner, 2);

    expect((await rowOf(theirs.data.id)).untrusted).toBe(true);
    expect((await rowOf(ours.data.id)).untrusted).toBe(false);
  });

  it("keeps the marker through an accept, and puts it on a quest created from it", async ({
    expect,
  }) => {
    const owner = await createTestUser(ctx);
    const outsider = await createTestUser(ctx);
    const projectId = await createProject(ctx, owner);
    const filed = await submit(ctx, projectId, outsider, 1);

    await ctx.feedbackController.acceptFeedback.fetch(
      { params: { projectId, feedbackId: filed.data.id } },
      { user: owner },
    );
    expect((await rowOf(filed.data.id)).untrusted).toBe(true);

    const created = await ctx.alepha.inject(QuestController).createQuest.fetch(
      {
        body: {
          projectId,
          title: "Fix the bug",
          area: "web",
          priority: "medium",
          feedbackId: filed.data.id,
        },
      },
      { user: owner },
    );
    const quest = await ctx.alepha
      .inject(Rows)
      .quests.getOne({ where: { id: { eq: created.data.id } } });
    expect(quest.untrusted).toBe(true);
    expect(quest.untrustedConfirmedAt).toBeFalsy();

    const plain = await ctx.alepha.inject(QuestController).createQuest.fetch(
      {
        body: {
          projectId,
          title: "Unrelated",
          area: "web",
          priority: "medium",
        },
      },
      { user: owner },
    );
    const trusted = await ctx.alepha
      .inject(Rows)
      .quests.getOne({ where: { id: { eq: plain.data.id } } });
    expect(trusted.untrusted).toBe(false);
  });
  describe("trust (#Q4216)", () => {
    const trust = (
      projectId: number,
      feedbackId: number,
      user: Record<string, unknown>,
    ) =>
      ctx.feedbackController.trustFeedback.fetch(
        { params: { projectId, feedbackId } },
        { user: user as { id: string; roles: string[] } },
      );

    it("records who trusted an untrusted item and when, and keeps the marker", async ({
      expect,
    }) => {
      const owner = await createTestUser(ctx);
      const outsider = await createTestUser(ctx);
      const projectId = await createProject(ctx, owner);
      const filed = await submit(ctx, projectId, outsider, 1);

      const out = await trust(projectId, filed.data.id, owner);
      expect(out.data.trustedBy).toBe(owner.id);
      const row = await rowOf(filed.data.id);
      expect(row.untrusted).toBe(true);
      expect(row.trustedAt).toBeTruthy();
      expect(row.trustedBy).toBe(owner.id);

      const read = await ctx.feedbackController.getFeedback.fetch(
        { params: { projectId, feedbackId: filed.data.id } },
        { user: owner },
      );
      expect(read.data.truster?.id).toBe(owner.id);
    });

    it("refuses an API key, a job key and an MCP token: a person trusts, never a machine", async ({
      expect,
    }) => {
      const owner = await createTestUser(ctx);
      const outsider = await createTestUser(ctx);
      const projectId = await createProject(ctx, owner);
      const filed = await submit(ctx, projectId, outsider, 1);

      // A job key is an API key; the MCP authenticates by API key or by an
      // OAuth access token.
      for (const credential of [
        { type: "api-key", id: crypto.randomUUID() },
        { type: "oauth", clientId: "mcp-client" },
      ]) {
        // `run`, not `fetch`: the user is handed over as it is, credential
        // and all, where `fetch` signs a session token from it.
        await expect(
          ctx.feedbackController.trustFeedback.run(
            { params: { projectId, feedbackId: filed.data.id } },
            {
              user: { ...owner, credential } as UserAccountToken,
            },
          ),
        ).rejects.toThrow(/signed-in session/);
      }
      expect((await rowOf(filed.data.id)).trustedAt).toBeFalsy();
    });

    it("refuses a reporter outside the team, and an item the team wrote", async ({
      expect,
    }) => {
      const owner = await createTestUser(ctx);
      const outsider = await createTestUser(ctx);
      const projectId = await createProject(ctx, owner);
      const theirs = await submit(ctx, projectId, outsider, 1);
      const ours = await submit(ctx, projectId, owner, 2);

      await expect(
        trust(projectId, theirs.data.id, outsider),
      ).rejects.toMatchObject({ status: 403 });
      await expect(trust(projectId, ours.data.id, owner)).rejects.toMatchObject(
        { status: 400 },
      );
    });

    it("counts the pending items that wait for a confirmation", async ({
      expect,
    }) => {
      const owner = await createTestUser(ctx);
      const outsider = await createTestUser(ctx);
      const projectId = await createProject(ctx, owner);
      const a = await submit(ctx, projectId, outsider, 1);
      await submit(ctx, projectId, outsider, 2);
      await submit(ctx, projectId, owner, 3);

      const count = () =>
        ctx.feedbackController.countFeedback.fetch(
          { params: { projectId }, query: { status: "pending" } },
          { user: owner },
        );
      expect((await count()).data).toEqual({ count: 3, awaitingTrust: 2 });
      await trust(projectId, a.data.id, owner);
      expect((await count()).data).toEqual({ count: 3, awaitingTrust: 1 });
    });

    it("gives a quest created from a trusted item its confirmation, no second one asked", async ({
      expect,
    }) => {
      const owner = await createTestUser(ctx);
      const outsider = await createTestUser(ctx);
      const projectId = await createProject(ctx, owner);
      const filed = await submit(ctx, projectId, outsider, 1);
      await trust(projectId, filed.data.id, owner);
      await ctx.feedbackController.acceptFeedback.fetch(
        { params: { projectId, feedbackId: filed.data.id } },
        { user: owner },
      );

      const created = await ctx.alepha
        .inject(QuestController)
        .createQuest.fetch(
          {
            body: {
              projectId,
              title: "Fix the bug",
              area: "web",
              priority: "medium",
              feedbackId: filed.data.id,
            },
          },
          { user: owner },
        );
      const quest = await ctx.alepha
        .inject(Rows)
        .quests.getOne({ where: { id: { eq: created.data.id } } });
      expect(quest.untrusted).toBe(true);
      expect(quest.untrustedConfirmedAt).toBeTruthy();
      expect(quest.untrustedConfirmedBy).toBe(owner.id);
    });
  });

  describe("trust a reporter (#Q4725)", () => {
    const trustReporter = (
      projectId: number,
      feedbackId: number,
      user: { id: string; roles: string[] },
    ) =>
      ctx.feedbackController.trustReporter.fetch(
        { params: { projectId, feedbackId } },
        { user },
      );

    const auditsOf = (action: string) =>
      ctx.alepha.inject(Rows).audits.findMany({
        where: { action: { eq: action } },
      });

    it("trusts the reporter's pending items in the project, and what they send later", async ({
      expect,
    }) => {
      const owner = await createTestUser(ctx);
      const outsider = await createTestUser(ctx);
      const other = await createTestUser(ctx);
      const projectId = await createProject(ctx, owner);
      const elsewhere = await createProject(ctx, owner, "Elsewhere");
      const a = await submit(ctx, projectId, outsider, 1);
      // An outsider files five a day: the rate limit holds for a trusted
      // reporter too.
      const rejected = await submit(ctx, projectId, outsider, 3);
      const theirs = await submit(ctx, projectId, other, 4);
      const away = await submit(ctx, elsewhere, outsider, 5);
      await ctx.feedbackController.rejectFeedback.fetch(
        { params: { projectId, feedbackId: rejected.data.id } },
        { user: owner },
      );

      const out = await trustReporter(projectId, a.data.id, owner);
      expect(out.data).toEqual({ userId: outsider.id, trustedItems: 1 });

      const row = await rowOf(a.data.id);
      expect(row.untrusted).toBe(true);
      expect(row.trustedAt).toBeTruthy();
      expect(row.trustedBy).toBe(owner.id);
      // Only pending items, only theirs, only in this project.
      expect((await rowOf(rejected.data.id)).trustedAt).toBeFalsy();
      expect((await rowOf(theirs.data.id)).trustedAt).toBeFalsy();
      expect((await rowOf(away.data.id)).trustedAt).toBeFalsy();

      // Later: still untrusted by origin, trusted at submit.
      const later = await submit(ctx, projectId, outsider, 6);
      const laterRow = await rowOf(later.data.id);
      expect(laterRow.untrusted).toBe(true);
      expect(laterRow.trustedAt).toBeTruthy();
      expect(laterRow.trustedBy).toBe(owner.id);
      // Another project does not trust them.
      const laterAway = await submit(ctx, elsewhere, outsider, 7);
      expect((await rowOf(laterAway.data.id)).trustedAt).toBeFalsy();

      const audits = await auditsOf("trust-reporter");
      expect(audits).toHaveLength(1);
      expect(audits[0].userId).toBe(owner.id);
    });

    it("lists the trusted reporters, and a withdraw leaves trusted items trusted", async ({
      expect,
    }) => {
      const owner = await createTestUser(ctx);
      const outsider = await createTestUser(ctx);
      const projectId = await createProject(ctx, owner);
      const a = await submit(ctx, projectId, outsider, 1);
      await trustReporter(projectId, a.data.id, owner);

      const listed = await ctx.feedbackController.listTrustedReporters.fetch(
        { params: { projectId } },
        { user: owner },
      );
      expect(listed.data).toHaveLength(1);
      expect(listed.data[0].userId).toBe(outsider.id);
      expect(listed.data[0].trustedBy?.id).toBe(owner.id);

      await ctx.feedbackController.untrustReporter.fetch(
        { params: { projectId, userId: outsider.id } },
        { user: owner },
      );
      expect((await rowOf(a.data.id)).trustedAt).toBeTruthy();
      const next = await submit(ctx, projectId, outsider, 2);
      expect((await rowOf(next.data.id)).trustedAt).toBeFalsy();
      expect(
        (
          await ctx.feedbackController.listTrustedReporters.fetch(
            { params: { projectId } },
            { user: owner },
          )
        ).data,
      ).toEqual([]);
      expect(await auditsOf("untrust-reporter")).toHaveLength(1);

      await expect(
        ctx.feedbackController.untrustReporter.fetch(
          { params: { projectId, userId: outsider.id } },
          { user: owner },
        ),
      ).rejects.toMatchObject({ status: 404 });
    });

    it("drops an item's trust when its reporter rewrites it once no longer trusted", async ({
      expect,
    }) => {
      const owner = await createTestUser(ctx);
      const outsider = await createTestUser(ctx);
      const projectId = await createProject(ctx, owner);
      const a = await submit(ctx, projectId, outsider, 1);
      const b = await submit(ctx, projectId, outsider, 2);
      await trustReporter(projectId, a.data.id, owner);
      const edit = (feedbackId: number, title: string) =>
        ctx.feedbackController.updateMyFeedback.fetch(
          {
            params: { feedbackId },
            body: { title, description: "Rewritten" },
          },
          { user: outsider },
        );

      // Still trusted: the reporter's new text is trusted, as a new item
      // would be.
      await edit(a.data.id, "Edited while trusted");
      expect((await rowOf(a.data.id)).trustedAt).toBeTruthy();

      await ctx.feedbackController.untrustReporter.fetch(
        { params: { projectId, userId: outsider.id } },
        { user: owner },
      );
      // Withdrawn: an untouched item stays trusted, a rewritten one waits
      // for a member again.
      await edit(a.data.id, "Edited after the withdraw");
      const rewritten = await rowOf(a.data.id);
      expect(rewritten.trustedAt).toBeFalsy();
      expect(rewritten.trustedBy).toBeFalsy();
      expect((await rowOf(b.data.id)).trustedAt).toBeTruthy();
    });

    it("drops the trust a member gave an item when its reporter rewrites it", async ({
      expect,
    }) => {
      const owner = await createTestUser(ctx);
      const outsider = await createTestUser(ctx);
      const projectId = await createProject(ctx, owner);
      const a = await submit(ctx, projectId, outsider, 1);
      await ctx.feedbackController.trustFeedback.fetch(
        { params: { projectId, feedbackId: a.data.id } },
        { user: owner },
      );
      await ctx.feedbackController.updateMyFeedback.fetch(
        {
          params: { feedbackId: a.data.id },
          body: { title: "Not what the member read", description: "New" },
        },
        { user: outsider },
      );
      expect((await rowOf(a.data.id)).trustedAt).toBeFalsy();
    });

    it("drops the trusts a member gave once they lose feedback:triage or leave the project (#Q4786)", async ({
      expect,
    }) => {
      const owner = await createTestUser(ctx);
      const demoted = await createTestUser(ctx);
      const leaving = await createTestUser(ctx);
      const kept = await createTestUser(ctx);
      const outsiders = await Promise.all(
        [1, 2, 3].map(() => createTestUser(ctx)),
      );
      const projectId = await createProject(ctx, owner);
      for (const member of [demoted, leaving, kept]) {
        await createTestMemberByProjectId(ctx.alepha, projectId, member.id, {
          rank: "admin",
        });
      }
      const givers = [demoted, leaving, kept];
      for (const [i, outsider] of outsiders.entries()) {
        const filed = await submit(ctx, projectId, outsider, i);
        await trustReporter(projectId, filed.data.id, givers[i]!);
      }

      // One loses the right with their rank, one leaves the project.
      await createTestMemberByProjectId(ctx.alepha, projectId, demoted.id, {
        rank: "viewer",
      });
      const security = ctx.alepha.inject(ProjectSecurityService);
      await security.members.deleteMany({
        organizationId: { eq: await security.organizationIdOf(projectId) },
        userId: { eq: leaving.id },
      });

      const listed = await ctx.feedbackController.listTrustedReporters.fetch(
        { params: { projectId } },
        { user: owner },
      );
      expect(listed.data.map((it) => it.userId)).toEqual([outsiders[2]!.id]);
      expect(
        (await ctx.alepha.inject(Rows).trustedReporters.findMany({})).map(
          (it) => it.trustedBy,
        ),
      ).toEqual([kept.id]);

      // What the dropped reporters send now waits for a member again.
      const fromDemoted = await submit(ctx, projectId, outsiders[0]!, 10);
      expect((await rowOf(fromDemoted.data.id)).trustedAt).toBeFalsy();
      const fromKept = await submit(ctx, projectId, outsiders[2]!, 11);
      expect((await rowOf(fromKept.data.id)).trustedBy).toBe(kept.id);

      // A current triager trusts them again.
      await trustReporter(projectId, fromDemoted.data.id, owner);
      const again = await submit(ctx, projectId, outsiders[0]!, 12);
      expect((await rowOf(again.data.id)).trustedBy).toBe(owner.id);
    });

    it("keeps a trusted reporter trusted through an API key (#Q4786)", async ({
      expect,
    }) => {
      const owner = await createTestUser(ctx);
      const outsider = await createTestUser(ctx);
      const projectId = await createProject(ctx, owner);
      const a = await submit(ctx, projectId, outsider, 1);
      await trustReporter(projectId, a.data.id, owner);

      const byKey = await ctx.feedbackController.submitFeedback.run(
        {
          params: { projectId },
          body: { title: "By key", description: "Sent by a script" },
        },
        {
          user: {
            ...outsider,
            credential: { type: "api-key", id: crypto.randomUUID() },
          } as UserAccountToken,
        },
      );
      expect((await rowOf(byKey.id)).trustedBy).toBe(owner.id);
    });

    it("says whether the reporter is trusted, and trusts them from an item no longer pending (#Q4786)", async ({
      expect,
    }) => {
      const owner = await createTestUser(ctx);
      const outsider = await createTestUser(ctx);
      const projectId = await createProject(ctx, owner);
      const a = await submit(ctx, projectId, outsider, 1);
      await ctx.feedbackController.rejectFeedback.fetch(
        { params: { projectId, feedbackId: a.data.id } },
        { user: owner },
      );
      const detail = async () =>
        (
          await ctx.feedbackController.getFeedback.fetch(
            { params: { projectId, feedbackId: a.data.id } },
            { user: owner },
          )
        ).data;
      const listed = async () =>
        (
          await ctx.feedbackController.listFeedback.fetch(
            { params: { projectId }, query: { status: "rejected" } },
            { user: owner },
          )
        ).data.items.map((it) => it.reporterTrusted);
      expect((await detail()).reporterTrusted).toBe(false);
      expect(await listed()).toEqual([false]);

      const out = await trustReporter(projectId, a.data.id, owner);
      expect(out.data).toEqual({ userId: outsider.id, trustedItems: 0 });
      expect((await detail()).reporterTrusted).toBe(true);
      expect(await listed()).toEqual([true]);
      // The rejected item itself is not trusted by it.
      expect((await rowOf(a.data.id)).trustedAt).toBeFalsy();
    });

    it("trusts once: a second trust writes no second row and no second audit", async ({
      expect,
    }) => {
      const owner = await createTestUser(ctx);
      const outsider = await createTestUser(ctx);
      const projectId = await createProject(ctx, owner);
      const a = await submit(ctx, projectId, outsider, 1);
      await trustReporter(projectId, a.data.id, owner);
      const again = await trustReporter(projectId, a.data.id, owner);
      expect(again.data.trustedItems).toBe(0);
      expect(
        await ctx.alepha.inject(Rows).trustedReporters.findMany({}),
      ).toHaveLength(1);
      expect(await auditsOf("trust-reporter")).toHaveLength(1);
    });

    it("refuses a machine, a reporter outside the team, and an item the team wrote", async ({
      expect,
    }) => {
      const owner = await createTestUser(ctx);
      const outsider = await createTestUser(ctx);
      const projectId = await createProject(ctx, owner);
      const theirs = await submit(ctx, projectId, outsider, 1);
      const ours = await submit(ctx, projectId, owner, 2);

      for (const credential of [
        { type: "api-key", id: crypto.randomUUID() },
        { type: "oauth", clientId: "mcp-client" },
      ]) {
        await expect(
          ctx.feedbackController.trustReporter.run(
            { params: { projectId, feedbackId: theirs.data.id } },
            { user: { ...owner, credential } as UserAccountToken },
          ),
        ).rejects.toThrow(/signed-in session/);
      }
      await expect(
        trustReporter(projectId, theirs.data.id, outsider),
      ).rejects.toMatchObject({ status: 403 });
      await expect(
        trustReporter(projectId, ours.data.id, owner),
      ).rejects.toMatchObject({ status: 400 });
      await expect(
        ctx.feedbackController.listTrustedReporters.fetch(
          { params: { projectId } },
          { user: outsider },
        ),
      ).rejects.toMatchObject({ status: 403 });
      expect(
        await ctx.alepha.inject(Rows).trustedReporters.findMany({}),
      ).toHaveLength(0);
      expect((await rowOf(theirs.data.id)).trustedAt).toBeFalsy();
    });
  });

  describe("invite a reporter (#Q5567)", () => {
    const inviteReporter = (
      projectId: number,
      feedbackId: number,
      user: { id: string; roles: string[] },
      body: { rank?: string } = {},
    ) =>
      ctx.feedbackController.inviteReporter.fetch(
        { params: { projectId, feedbackId }, body },
        { user },
      );

    const auditsOf = (action: string) =>
      ctx.alepha.inject(Rows).audits.findMany({
        where: { action: { eq: action } },
      });

    it("invites an outside reporter, updates reporterMembership across none -> invited -> member, and keeps trust separate", async ({
      expect,
    }) => {
      const owner = await createTestUser(ctx);
      const outsider = await createTestUser(ctx);
      const projectId = await createProject(ctx, owner);
      const filed = await submit(ctx, projectId, outsider, 1);

      const readDetail = async () =>
        (
          await ctx.feedbackController.getFeedback.fetch(
            { params: { projectId, feedbackId: filed.data.id } },
            { user: owner },
          )
        ).data;
      const readByShortId = async () =>
        (
          await ctx.feedbackController.getFeedbackByShortId.fetch(
            { params: { projectId, shortId: filed.data.shortId } },
            { user: owner },
          )
        ).data;
      const readList = async () =>
        (
          await ctx.feedbackController.listFeedback.fetch(
            { params: { projectId }, query: { status: "pending" } },
            { user: owner },
          )
        ).data.items;

      // Before inviting: outsider is "none" on all member-facing reads, and
      // raw email is never exposed on the feedback resource.
      const before = await readDetail();
      expect(before.reporterMembership).toBe("none");
      expect((await readByShortId()).reporterMembership).toBe("none");
      expect((await readList()).map((it) => it.reporterMembership)).toEqual([
        "none",
      ]);
      expect("email" in (before.reporter ?? {})).toBe(false);

      // Reporter's own list must never expose reporterMembership.
      const myList = await ctx.feedbackController.listMyFeedback.fetch(
        { query: {} },
        { user: outsider },
      );
      expect(myList.data.content).toHaveLength(1);
      expect(myList.data.content[0].reporterMembership).toBeUndefined();

      // Invite the reporter.
      const invited = await inviteReporter(projectId, filed.data.id, owner);
      expect(invited.data.userId).toBe(outsider.id);
      expect(invited.data.invitationId).toBeTruthy();

      // Trust stays separate: the feedback item is still untrusted and not yet trusted.
      const afterInviteRow = await rowOf(filed.data.id);
      expect(afterInviteRow.untrusted).toBe(true);
      expect(afterInviteRow.trustedAt).toBeFalsy();

      // Audit entry recorded.
      const auditRows = await auditsOf("invite-reporter");
      expect(auditRows).toHaveLength(1);
      expect(auditRows[0].userId).toBe(owner.id);
      expect(auditRows[0].resourceId).toBe(String(filed.data.shortId));

      // Pending invitation now reflected as "invited".
      expect((await readDetail()).reporterMembership).toBe("invited");
      expect((await readList()).map((it) => it.reporterMembership)).toEqual([
        "invited",
      ]);

      // Second invite while pending is refused.
      await expect(
        inviteReporter(projectId, filed.data.id, owner),
      ).rejects.toMatchObject({ status: 400 });

      // Once the reporter accepts the invitation, status becomes "member"
      // and inviting again is refused.
      await ctx.alepha
        .inject(InvitationService)
        .accept(invited.data.invitationId, outsider as UserAccountToken);
      expect((await readDetail()).reporterMembership).toBe("member");
      expect((await readList()).map((it) => it.reporterMembership)).toEqual([
        "member",
      ]);
      await expect(
        inviteReporter(projectId, filed.data.id, owner),
      ).rejects.toMatchObject({ status: 400 });
    });

    it("accepts an optional assignable rank when inviting a reporter", async ({
      expect,
    }) => {
      const owner = await createTestUser(ctx);
      const outsider = await createTestUser(ctx);
      const projectId = await createProject(ctx, owner);
      const filed = await submit(ctx, projectId, outsider, 1);

      const res = await inviteReporter(projectId, filed.data.id, owner, {
        rank: "viewer",
      });
      const invitation = await ctx.alepha
        .inject(Rows)
        .invitations.getById(res.data.invitationId);
      expect(invitation.rank).toBe("viewer");
    });

    it("enforces invitation:create and sessionOnly, and refuses missing reporter or email", async ({
      expect,
    }) => {
      const owner = await createTestUser(ctx);
      const member = await createTestUser(ctx);
      const outsider = await createTestUser(ctx);
      const projectId = await createProject(ctx, owner);
      await createTestMemberByProjectId(ctx.alepha, projectId, member.id, {
        rank: "member",
      });
      const filed = await submit(ctx, projectId, outsider, 1);
      const ours = await submit(ctx, projectId, owner, 2);

      // Non-session credentials refused.
      for (const credential of [
        { type: "api-key", id: crypto.randomUUID() },
        { type: "oauth", clientId: "mcp-client" },
      ]) {
        await expect(
          ctx.feedbackController.inviteReporter.run(
            { params: { projectId, feedbackId: filed.data.id }, body: {} },
            { user: { ...owner, credential } as UserAccountToken },
          ),
        ).rejects.toThrow(/signed-in session/);
      }

      // Member without invitation:create and outsider are refused with 403.
      await expect(
        inviteReporter(projectId, filed.data.id, member),
      ).rejects.toMatchObject({ status: 403 });
      await expect(
        inviteReporter(projectId, filed.data.id, outsider),
      ).rejects.toMatchObject({ status: 403 });

      // Already a project member (team-written item) is refused with 400.
      const oursDetail = await ctx.feedbackController.getFeedback.fetch(
        { params: { projectId, feedbackId: ours.data.id } },
        { user: owner },
      );
      expect(oursDetail.data.reporterMembership).toBe("member");
      await expect(
        inviteReporter(projectId, ours.data.id, owner),
      ).rejects.toMatchObject({ status: 400 });

      // Missing reporterUserId is refused with 400.
      await ctx.alepha
        .inject(Rows)
        .feedback.updateById(filed.data.id, { reporterUserId: null });
      await expect(
        inviteReporter(projectId, filed.data.id, owner),
      ).rejects.toMatchObject({ status: 400 });

      // Reporter with no email address is refused with 400 and omits reporterMembership.
      const noEmailFiled = await submit(ctx, projectId, outsider, 3);
      await ctx.alepha
        .inject(Rows)
        .users.updateById(outsider.id, { email: null });
      const noEmailDetail = await ctx.feedbackController.getFeedback.fetch(
        { params: { projectId, feedbackId: noEmailFiled.data.id } },
        { user: owner },
      );
      expect(noEmailDetail.data.reporterMembership).toBeUndefined();
      await expect(
        inviteReporter(projectId, noEmailFiled.data.id, owner),
      ).rejects.toMatchObject({ status: 400 });
    });
  });
});
