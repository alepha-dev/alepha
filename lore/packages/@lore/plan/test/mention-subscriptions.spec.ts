import {
  eventSubscriptions,
  InvitationController,
  LoreInboxRecipientProvider,
  LoreNotificationPreferences,
  ProjectController,
  ProjectEventDelivery,
  SubscriptionController,
} from "@lore/core/api";
import { Alepha, z } from "alepha";
import { jobExecutionEntity } from "alepha/api/jobs";
import {
  notificationInboxEntity,
  NotificationInboxRecipientProvider,
  NotificationJobs,
  NotificationPreferenceProvider,
} from "alepha/api/notifications";
import { InvitationService } from "alepha/api/organizations";
import { AdminUserController, AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail, MemoryEmailProvider } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  LorePlanApi,
  QuestCommentController,
  QuestController,
} from "../src/api/index.ts";

class Probe {
  readonly inbox = $repository(notificationInboxEntity);
  readonly executions = $repository(jobExecutionEntity);
  readonly subscriptions = $repository(eventSubscriptions);
}

const adminUser = { id: crypto.randomUUID(), roles: ["admin"] };
const userDataSchema = z.object({ username: z.string(), email: z.email() });

/**
 * A mention reaches a member only through their own subscription to the
 * personal `mention` event (#Q4802): joining a project writes it, in the
 * inbox and on the phone (#Q6134), and a member who deletes it is told nothing and never subscribed
 * again.
 */
describe("the default mention subscription", () => {
  let alepha: Alepha;
  let probe: Probe;
  let mail: MemoryEmailProvider;

  beforeEach(async () => {
    alepha = Alepha.create({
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
    alepha.with({
      provide: NotificationPreferenceProvider,
      use: LoreNotificationPreferences,
    });
    alepha.with(LorePlanApi);
    probe = alepha.inject(Probe);
    mail = alepha.inject(MemoryEmailProvider);
    await alepha.start();
  });

  afterEach(async () => {
    await alepha.stop();
  });

  /**
   * The job layer drains its jobs itself: wait for the delivery job and the
   * notifications it pushed to end.
   */
  const settle = async (): Promise<void> => {
    const names = [
      ProjectEventDelivery.JOB,
      alepha.inject(NotificationJobs).sendNotification.name,
    ];
    const terminal = new Set(["ok", "error", "cancelled"]);
    for (let attempt = 0; attempt < 100; attempt++) {
      const rows = await probe.executions.findMany({
        where: { jobName: { inArray: names } },
      });
      if (rows.every((row) => terminal.has(String(row.status)))) return;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };

  const createUser = async (username: string) => {
    const fake = alepha.inject(FakeProvider).generate(userDataSchema);
    const res = await alepha
      .inject(AdminUserController)
      .createUser.fetch(
        { body: { ...fake, username, roles: ["user"] } },
        { user: adminUser },
      );
    return { id: res.data.id, roles: res.data.roles, email: fake.email };
  };

  /**
   * An owner with a project and a quest, and a member who joined it by
   * accepting an invitation, the way a person does.
   */
  const world = async () => {
    const owner = await createUser("owner");
    const member = await createUser("nfo");
    const { data: project } = await alepha
      .inject(ProjectController)
      .createProject.fetch(
        { body: { title: "Mentions" } },
        { user: { id: owner.id, roles: owner.roles } },
      );
    const { data: invitation } = await alepha
      .inject(InvitationController)
      .createInvitation.fetch(
        {
          body: {
            email: member.email,
            resourceType: "project",
            resourceId: String(project.id),
          },
        },
        { user: { id: owner.id, roles: owner.roles } },
      );
    await alepha.inject(InvitationService).accept(invitation.id, {
      id: member.id,
      roles: member.roles,
      email: member.email,
    });
    const { data: quest } = await alepha
      .inject(QuestController)
      .createQuest.fetch(
        {
          body: {
            projectId: project.id,
            title: "Something to talk about",
            description: "",
            area: "ops",
            priority: "low",
          },
        },
        { user: { id: owner.id, roles: owner.roles } },
      );
    await settle();
    // What the invitation itself sent is not what this file asks about.
    await probe.inbox.deleteMany({});
    mail.records.length = 0;
    const mention = async (body: string) => {
      await alepha
        .inject(QuestCommentController)
        .createQuestComment.fetch(
          { params: { id: quest.shortId }, body: { body } },
          { user: { id: owner.id, roles: owner.roles } },
        );
      await settle();
    };
    return { owner, member, project, mention };
  };

  const mentionRows = (projectId: number) =>
    probe.subscriptions.findMany({
      where: { projectId: { eq: projectId }, event: { eq: "mention" } },
    });

  it("is written for the inbox and the phone, of the owner and of a member who joins", async ({
    expect,
  }) => {
    const { owner, member, project } = await world();

    const rows = await mentionRows(project.id);
    expect(
      rows.map((it) => ({ memberId: it.memberId, channels: it.channels })),
    ).toEqual(
      expect.arrayContaining([
        { memberId: owner.id, channels: ["inapp", "push"] },
        { memberId: member.id, channels: ["inapp", "push"] },
      ]),
    );
    expect(rows).toHaveLength(2);
  });

  it("tells a new member in the app and never emails them", async ({
    expect,
  }) => {
    const { member, mention } = await world();

    await mention("@nfo can you look at this?");

    const inbox = await probe.inbox.findMany({
      where: { userId: { eq: member.id } },
    });
    expect(inbox).toHaveLength(1);
    expect(inbox[0]!.title).toBe("owner mentioned you in #Q1");
    expect(
      mail.records.filter((it) => it.to === member.email.toLowerCase()),
    ).toHaveLength(0);
  });

  it("tells nothing once the member deleted it, and is not written again", async ({
    expect,
  }) => {
    const { member, project, mention } = await world();
    const own = (await mentionRows(project.id)).find(
      (it) => it.memberId === member.id,
    );
    await alepha
      .inject(SubscriptionController)
      .deleteSubscription.fetch(
        { params: { projectId: project.id, id: own!.id } },
        { user: { id: member.id, roles: member.roles } },
      );

    await mention("@nfo still there?");

    expect(
      await probe.inbox.findMany({ where: { userId: { eq: member.id } } }),
    ).toHaveLength(0);
    expect(
      (await mentionRows(project.id)).filter((it) => it.memberId === member.id),
    ).toHaveLength(0);
  });

  it("is personal: never a channel's, nor set for another member", async ({
    expect,
  }) => {
    const { owner, member, project } = await world();
    const set = (body: Record<string, unknown>) =>
      alepha
        .inject(SubscriptionController)
        .setSubscription.fetch(
          { params: { projectId: project.id }, body: body as never },
          { user: { id: owner.id, roles: owner.roles } },
        );

    await expect(
      set({ event: "mention", memberId: member.id, channels: ["email"] }),
    ).rejects.toThrow(/personal/);
    // Nor removed by a manager: nothing would write it again.
    const theirs = (await mentionRows(project.id)).find(
      (it) => it.memberId === member.id,
    );
    await expect(
      alepha
        .inject(SubscriptionController)
        .deleteSubscription.fetch(
          { params: { projectId: project.id, id: theirs!.id } },
          { user: { id: owner.id, roles: owner.roles } },
        ),
    ).rejects.toThrow(/Only the member/);
    // The owner adds email to their own, which is theirs to do.
    const own = await set({ event: "mention", channels: ["inapp", "email"] });
    expect(own.data.channels).toEqual(["inapp", "email"]);
  });
});
