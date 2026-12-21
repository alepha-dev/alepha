import { $hook, Alepha, z } from "alepha";
import { AlephaApiJobs } from "alepha/api/jobs";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrmTestPostgres } from "alepha/orm";
import { AlephaSms } from "alepha/sms";
import { describe, it } from "vitest";

import {
  $notification,
  AlephaApiNotifications,
  type NotificationInboxChangedEvent,
  NotificationInboxController,
  notificationInboxEntity,
  NotificationInboxRecipientProvider,
  NotificationInboxService,
} from "../index.ts";

const CONTACT = "member@example.com";
const USER = "5a1d5f4e-1c2b-4a6d-9f10-2b7c8d9e0a42";

class Recipients extends NotificationInboxRecipientProvider {
  public override async resolve(contact: string) {
    return contact === CONTACT ? { userId: USER } : null;
  }
}

class Templates {
  readonly mentioned = $notification({
    name: "inbox-changed-mentioned",
    schema: z.object({ quest: z.text() }),
    inbox: {
      title: (v) => `Mentioned in ${v.quest}`,
      href: (v) => `/quests/${v.quest}`,
      scope: () => "project:7",
      scopeLabel: () => "Acme",
    },
  });

  readonly rows = $repository(notificationInboxEntity);
}

/**
 * Records every `notification:inbox:changed`, and throws on demand: the
 * write it reports must never fail with it.
 */
class Listener {
  public events: NotificationInboxChangedEvent[] = [];
  public throws = false;

  protected readonly onChanged = $hook({
    on: "notification:inbox:changed",
    handler: (event) => {
      this.events.push(event);
      if (this.throws) {
        throw new Error("listener down");
      }
    },
  });
}

describe("notification:inbox:changed", () => {
  const boot = async () => {
    const alepha = Alepha.create({ env: { LOG_LEVEL: "error" } })
      .with({ provide: NotificationInboxRecipientProvider, use: Recipients })
      .with(AlephaOrmTestPostgres)
      .with(AlephaEmail)
      .with(AlephaSms)
      .with(AlephaApiJobs)
      .with(AlephaApiNotifications)
      .with(Listener);
    const templates = alepha.inject(Templates);
    const listener = alepha.inject(Listener);
    await alepha.start();
    await templates.rows.deleteMany({ userId: { eq: USER } });

    const user = { id: USER, realm: "default", sessionId: "s-1" };
    const controller = alepha.inject(NotificationInboxController);
    const push = (quest: string) =>
      templates.mentioned.push({
        contact: CONTACT,
        lang: "en",
        variables: { quest },
        inline: true,
      });

    return {
      alepha,
      templates,
      listener,
      controller,
      user,
      push,
      service: alepha.inject(NotificationInboxService),
    };
  };

  it("fires when a message is filed", async ({ expect }) => {
    const { listener, push } = await boot();

    await push("Q1");

    expect(listener.events).toEqual([
      {
        userId: USER,
        action: "created",
        scope: "project:7",
        count: 1,
        template: "inbox-changed-mentioned",
        href: "/quests/Q1",
      },
    ]);
  });

  it("fires when one message is marked read, once", async ({ expect }) => {
    const { listener, push, controller, templates, user } = await boot();
    await push("Q2");
    const [row] = await templates.rows.findMany({
      where: { userId: { eq: USER } },
    });
    listener.events = [];

    await controller.markInboxRead({ params: { id: row.id } }, { user });
    await controller.markInboxRead({ params: { id: row.id } }, { user });

    expect(listener.events).toEqual([
      {
        userId: USER,
        action: "read",
        scope: "project:7",
        count: 1,
        template: "inbox-changed-mentioned",
        href: "/quests/Q2",
      },
    ]);
  });

  it("fires on mark all read, only when something changed", async ({
    expect,
  }) => {
    const { listener, push, controller, user } = await boot();
    await push("Q3");
    await push("Q4");
    listener.events = [];

    await controller.markAllInboxRead({ query: {} }, { user });
    await controller.markAllInboxRead({ query: {} }, { user });

    expect(listener.events).toEqual([
      { userId: USER, action: "readAll", scope: undefined, count: 2 },
    ]);
  });

  it("fires on markReadByHref, only when something changed", async ({
    expect,
  }) => {
    const { listener, push, service } = await boot();
    await push("Q5");
    listener.events = [];

    expect(await service.markReadByHref(USER, "/quests/Q5")).toBe(1);
    expect(await service.markReadByHref(USER, "/quests/Q5")).toBe(0);

    expect(listener.events).toEqual([
      {
        userId: USER,
        action: "readByHref",
        scope: undefined,
        count: 1,
        href: "/quests/Q5",
      },
    ]);
  });

  it("never fails the write when a listener throws", async ({ expect }) => {
    const { listener, push, controller, templates, user } = await boot();
    listener.throws = true;

    await push("Q6");
    const rows = await templates.rows.findMany({
      where: { userId: { eq: USER } },
    });
    expect(rows).toHaveLength(1);

    await expect(
      controller.markAllInboxRead({ query: {} }, { user }),
    ).resolves.toEqual(expect.objectContaining({ ok: true }));
    expect(listener.events.map((it) => it.action)).toEqual([
      "created",
      "readAll",
    ]);
  });
});
