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

  readonly commented = $notification({
    name: "inbox-changed-commented",
    schema: z.object({ comment: z.text(), text: z.text() }),
    inbox: {
      title: () => "A comment",
      body: (v) => v.text,
      href: () => "/quests/Q9",
      source: (v) => (v.comment ? `comment:${v.comment}` : ""),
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

  it("clears the body of every message written from a source, and only those (#Q6194)", async ({
    expect,
  }) => {
    const { listener, templates, service } = await boot();
    const comment = (id: string, text: string) =>
      templates.commented.push({
        contact: CONTACT,
        lang: "en",
        variables: { comment: id, text },
        inline: true,
      });
    await comment("1", "an insult");
    await comment("2", "kept");
    await comment("", "no source");
    expect(listener.events.map((it) => it.source)).toEqual([
      "comment:1",
      "comment:2",
      undefined,
    ]);
    listener.events = [];

    expect(await service.clearBySource(["comment:1"])).toBe(1);
    expect(await service.clearBySource(["comment:1"])).toBe(0);
    expect(await service.clearBySource([])).toBe(0);

    const rows = await templates.rows.findMany({
      where: { userId: { eq: USER } },
    });
    expect(new Set(rows.map((it) => it.body ?? null))).toEqual(
      new Set(["kept", "no source", null]),
    );
    expect(rows).toHaveLength(3);
    expect(rows.map((it) => it.title)).toEqual(Array(3).fill("A comment"));
    expect(listener.events).toEqual([
      { userId: USER, action: "cleared", count: 1 },
    ]);
  });

  it("clears every message of one scope that names a source, and leaves the others", async ({
    expect,
  }) => {
    const { listener, templates, service } = await boot();
    const file = (scope: string, source: string | undefined, body: string) =>
      templates.rows.create({
        userId: USER,
        scope,
        source,
        body,
        template: "inbox-changed-commented",
        title: "A comment",
        href: "/quests/Q9",
      });
    await file("project:7", "comment:1", "quoted");
    await file("project:7", "comment:2", "quoted too");
    await file("project:7", undefined, "no source");
    await file("project:8", "comment:3", "another scope");
    listener.events = [];

    expect(await service.clearByScope("project:7")).toBe(2);
    expect(await service.clearByScope("project:7")).toBe(0);

    const rows = await templates.rows.findMany({
      where: { userId: { eq: USER } },
    });
    expect(new Set(rows.map((it) => it.body ?? null))).toEqual(
      new Set(["another scope", "no source", null]),
    );
    expect(rows).toHaveLength(4);
    expect(listener.events).toEqual([
      { userId: USER, action: "cleared", count: 2 },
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
