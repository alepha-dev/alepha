import {
  InvitationController,
  LoreInboxRecipientProvider,
  LoreNotificationPreferences,
  MemberFeed,
  ProjectController,
} from "@lore/core/api";
import { INBOX_CHANGED, type MemberFeedFrame } from "@lore/core/schemas";
import { Alepha, z } from "alepha";
import { jobExecutionEntity } from "alepha/api/jobs";
import {
  $notification,
  notificationInboxEntity,
  NotificationInboxController,
  NotificationInboxRecipientProvider,
  NotificationInboxService,
  NotificationJobs,
  NotificationPreferenceProvider,
} from "alepha/api/notifications";
import { InvitationService } from "alepha/api/organizations";
import { AdminUserController, AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { afterEach, beforeEach, describe, it } from "vitest";

import { LoreCoreApi } from "../src/api/index.ts";

/**
 * The live feed, recorded instead of sent.
 */
class RecordingFeed extends MemberFeed {
  public frames: Array<{ userIds: string[]; frame: MemberFeedFrame }> = [];

  public override async emit(
    userIds: string[],
    frame: MemberFeedFrame,
  ): Promise<void> {
    this.frames.push({ userIds, frame });
  }
}

class Probe {
  readonly inbox = $repository(notificationInboxEntity);
  readonly executions = $repository(jobExecutionEntity);

  /**
   * A general inbox alert, the shape a mention or a release takes.
   */
  readonly alert = $notification({
    name: "test:inbox-feed:alert",
    schema: z.object({ n: z.text() }),
    inbox: {
      title: (v) => `Alert ${v.n}`,
      href: (v) => `/acme/quests/${v.n}`,
      scope: () => "project:1",
      scopeLabel: () => "Acme",
    },
  });
}

const adminUser = { id: crypto.randomUUID(), roles: ["admin"] };
const userDataSchema = z.object({ username: z.string(), email: z.email() });

/**
 * Every inbox write reaches the member's open tabs as an `inbox.changed`
 * frame carrying the unread total read after it (#Q5648).
 */
describe("the live unread count", () => {
  let alepha: Alepha;
  let probe: Probe;
  let feed: RecordingFeed;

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
    alepha.with({ provide: MemberFeed, use: RecordingFeed });
    alepha.with(LoreCoreApi);
    probe = alepha.inject(Probe);
    feed = alepha.inject(MemberFeed) as RecordingFeed;
    await alepha.start();
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const settle = async (): Promise<void> => {
    const name = alepha.inject(NotificationJobs).sendNotification.name;
    const terminal = new Set(["ok", "error", "cancelled"]);
    for (let attempt = 0; attempt < 50; attempt++) {
      const rows = await probe.executions.findMany({
        where: { jobName: { eq: name } },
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

  const alert = async (userId: string, n: string) => {
    await probe.alert.push({
      contact: `lore-user:${userId}`,
      lang: "en",
      variables: { n },
      inline: true,
    });
  };

  const inboxFrames = (userId: string) =>
    feed.frames
      .filter(
        (it) => it.frame.kind === INBOX_CHANGED && it.userIds.includes(userId),
      )
      .map((it) => it.frame.data);

  it("sends the unread total when an alert is filed", async ({ expect }) => {
    const member = await createUser("member");

    await alert(member.id, "1");
    await alert(member.id, "2");

    expect(inboxFrames(member.id)).toEqual([
      {
        unreadCount: 1,
        action: "created",
        scope: "project:1",
        template: "test:inbox-feed:alert",
        href: "/acme/quests/1",
      },
      expect.objectContaining({ unreadCount: 2, action: "created" }),
    ]);
  });

  it("sends it on mark read, mark all read and markReadByHref", async ({
    expect,
  }) => {
    const member = await createUser("member");
    const user = { id: member.id, realm: "default", sessionId: "s-1" };
    for (const n of ["1", "2", "3", "4"]) {
      await alert(member.id, n);
    }
    const [first] = await probe.inbox.findMany({
      where: { userId: { eq: member.id }, href: { eq: "/acme/quests/1" } },
    });
    feed.frames = [];
    const controller = alepha.inject(NotificationInboxController);

    await controller.markInboxRead({ params: { id: first.id } }, { user });
    await alepha
      .inject(NotificationInboxService)
      .markReadByHref(member.id, "/acme/quests/2");
    await controller.markAllInboxRead({ query: {} }, { user });
    await controller.markAllInboxRead({ query: {} }, { user });

    expect(
      inboxFrames(member.id).map((it) => [it.action, it.unreadCount]),
    ).toEqual([
      ["read", 3],
      ["readByHref", 2],
      ["readAll", 0],
    ]);
  });

  it("sends it when an accepted invitation settles its entry", async ({
    expect,
  }) => {
    const owner = await createUser("owner");
    const invitee = await createUser("invitee");
    const { data: project } = await alepha
      .inject(ProjectController)
      .createProject.fetch(
        { body: { title: "Invited" } },
        { user: { id: owner.id, roles: owner.roles } },
      );
    const { data: invitation } = await alepha
      .inject(InvitationController)
      .createInvitation.fetch(
        {
          body: {
            email: invitee.email,
            resourceType: "project",
            resourceId: String(project.id),
          },
        },
        { user: { id: owner.id, roles: owner.roles } },
      );
    await settle();
    expect(inboxFrames(invitee.id)).toEqual([
      expect.objectContaining({ unreadCount: 1, action: "created" }),
    ]);
    feed.frames = [];

    await alepha.inject(InvitationService).accept(invitation.id, {
      id: invitee.id,
      roles: invitee.roles,
      email: invitee.email,
    });

    expect(inboxFrames(invitee.id)).toEqual([
      {
        unreadCount: 0,
        action: "read",
        scope: `project:${project.id}`,
        template: "lore:invitation:received",
      },
    ]);
  });

  it("never reaches another member", async ({ expect }) => {
    const member = await createUser("member");
    const other = await createUser("other");

    await alert(member.id, "1");

    expect(inboxFrames(other.id)).toEqual([]);
    expect(feed.frames.every((it) => it.userIds.length === 1)).toBe(true);
  });
});
