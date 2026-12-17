import {
  NotificationHtmlEscaper,
  LoreInboxRecipientProvider,
  ProjectEventNotifications,
} from "@lore/core/api";
import { projects, users } from "@lore/core/schemas";
import { Alepha } from "alepha";
import {
  notificationInboxEntity,
  NotificationInboxRecipientProvider,
} from "alepha/api/notifications";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail, MemoryEmailProvider } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";

class Rows {
  readonly inbox = $repository(notificationInboxEntity);
  readonly users = $repository(users);
  readonly projects = $repository(projects);
}

const setup = async () => {
  const alepha = Alepha.create({
    env: { LOG_LEVEL: "error", SERVER_PORT: 0, DATABASE_URL: ":memory:" },
  });

  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  // The substitution `main.server.ts` makes, before `LoreCoreApi` puts the
  // framework's default into use.
  alepha.with({
    provide: NotificationInboxRecipientProvider,
    use: LoreInboxRecipientProvider,
  });
  bootLore(alepha);

  const rows = alepha.inject(Rows);
  await alepha.start();

  return {
    alepha,
    rows,
    templates: alepha.inject(ProjectEventNotifications),
    recipients: alepha.inject(NotificationInboxRecipientProvider),
  };
};

describe("Lore's inbox notifications", () => {
  it("resolves an address to its user, normalizing on the way in", async ({
    expect,
  }) => {
    const { alepha, recipients, rows } = await setup();

    // ⚠️ Stored MIXED CASE, deliberately. `users.email` is not normalized on
    // the way in - `AdminUserController` stores what it was given - so a
    // lower-cased argument compared against the stored spelling matches
    // nothing, and every such account reads as "belongs to nobody".
    const user = await rows.users.create({
      username: "nfo",
      email: "Member@Example.com",
    });

    expect(await recipients.resolve("member@example.com")).toEqual({
      userId: user.id,
    });
    // The channel lower-cases before asking; this proves the provider also
    // survives whitespace and a capital the caller did not strip.
    expect(await recipients.resolve("  MEMBER@Example.com  ")).toEqual({
      userId: user.id,
    });
    expect(await recipients.resolve("stranger@example.com")).toBeNull();
    expect(await recipients.resolve("   ")).toBeNull();

    await alepha.stop();
  });

  /**
   * ⚠️ `$notification` falls back to the property key, and that string is
   * written into ninety days of receipts. A rename refactor must not be able
   * to change it silently.
   */
  it("names its templates explicitly", async ({ expect }) => {
    const { alepha, templates } = await setup();

    expect(templates.inbox.name).toBe("lore:project-event:inbox");
    expect(templates.email.name).toBe("lore:project-event:email");

    await alepha.stop();
  });

  it("files an event in the inbox with a readable scope chip", async ({
    expect,
  }) => {
    const { alepha, rows, templates } = await setup();

    const user = await rows.users.create({
      username: "nfo",
      email: "Member@Example.com",
    });

    await templates.inbox.push({
      contact: `lore-user:${user.id}`,
      lang: "en",
      variables: {
        title: "Fabrice mentioned you in #Q402",
        text: "@nfo could you look at this one",
        projectTitle: "Alepha",
        href: "/alepha/quests/402",
        url: "https://lore.alepha.app/alepha/quests/402",
        scope: "project:1",
      },
      inline: true,
    });

    const [row] = await rows.inbox.findMany({});
    expect(row).toMatchObject({
      title: "Fabrice mentioned you in #Q402",
      body: "@nfo could you look at this one",
      href: "/alepha/quests/402",
      scope: "project:1",
      // Without this the bell's chip would read `project:1`.
      scopeLabel: "Alepha",
      template: "lore:project-event:inbox",
      category: "notifications",
    });

    await alepha.stop();
  });

  /**
   * A contact nobody owns is an ordinary outcome. The channel declines
   * through `unavailable()`, so nothing is filed and nothing throws.
   */
  it("files nothing for an address that belongs to nobody", async ({
    expect,
  }) => {
    const { alepha, rows, templates } = await setup();

    await templates.inbox.push({
      contact: "stranger@example.com",
      lang: "en",
      variables: {
        title: "t",
        text: "e",
        projectTitle: "Alepha",
        href: "/x",
        url: "https://example.com/x",
        scope: "project:1",
      },
      inline: true,
    });

    expect(await rows.inbox.findMany({})).toHaveLength(0);

    await alepha.stop();
  });

  /**
   * The escaper is one class now. These two are the classes that used to
   * carry their own copy, and a DKIM-signed email is a high-trust surface to
   * inject an anchor into.
   */
  it("still escapes user-controlled strings in the templates that were lifted", async ({
    expect,
  }) => {
    const { alepha } = await setup();

    const escaper = alepha.inject(NotificationHtmlEscaper);
    expect(escaper.escape(`<img src=x onerror="alert('1')">&`)).toBe(
      "&lt;img src=x onerror=&quot;alert(&#39;1&#39;)&quot;&gt;&amp;",
    );

    await alepha.stop();
  });

  it("renders a project-event email with badge, manage link and unsubscribe link when PUBLIC_URL is set", async ({
    expect,
  }) => {
    const alepha = Alepha.create({
      env: {
        LOG_LEVEL: "error",
        SERVER_PORT: 0,
        DATABASE_URL: ":memory:",
        PUBLIC_URL: "https://lore.example",
        APP_SECRET: "a-spec-secret-for-unsubscribe-links",
      },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with({
      provide: NotificationInboxRecipientProvider,
      use: LoreInboxRecipientProvider,
    });
    bootLore(alepha);
    await alepha.start();

    const templates = alepha.inject(ProjectEventNotifications);
    await templates.email.push({
      contact: "ops@example.com",
      lang: "en",
      variables: {
        projectTitle: "Acme",
        title: "Web probe is down",
        text: "https://acme.example: timeout.",
        href: "/acme/monitors/1",
        url: "https://lore.example/acme/monitors/1",
        scope: "project:1",
        badge: { tone: "error", label: "Monitor down" },
        manageUrl: "https://lore.example/acme/settings/notifications?mine=1",
      },
      inline: true,
    });

    const sent = alepha.inject(MemoryEmailProvider).last;
    expect(sent?.subject).toBe("Acme: Web probe is down");
    expect(sent?.body).toContain("Monitor down");
    expect(sent?.body).toContain("https://lore.example/logo-512x512-light.png");
    expect(sent?.body).toContain(
      "https://lore.example/acme/settings/notifications?mine=1",
    );
    expect(sent?.body).toContain("Unsubscribe");
    expect(sent?.text).toContain(
      "Manage notifications: https://lore.example/acme/settings/notifications?mine=1",
    );
    expect(sent?.text).toContain("Unsubscribe: https://lore.example/");

    await alepha.stop();
  });
});
