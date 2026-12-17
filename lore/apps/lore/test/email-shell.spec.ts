import {
  LoreEmailShellProvider,
  ProjectEventNotifications,
} from "@lore/core/api";
import { Alepha, z } from "alepha";
import { ApiKeyNotifications } from "alepha/api/keys";
import {
  $notification,
  NotificationEmailShellProvider,
} from "alepha/api/notifications";
import { UserNotifications } from "alepha/api/users";
import { MemoryEmailProvider } from "alepha/email";
import { afterEach, describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";

class TestFragmentTemplates {
  public readonly weeklyDigest = $notification({
    name: "test-weekly-digest",
    category: "updates",
    schema: z.object({ summary: z.text() }),
    email: {
      subject: "Weekly digest",
      body: (it) => `<h1>Weekly digest</h1><p>${it.summary}</p>`,
    },
  });
}

describe("LoreEmailShellProvider integration", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    if (alepha) {
      await alepha.stop();
      alepha = undefined;
    }
  });

  const setup = async (env: Record<string, string> = {}) => {
    alepha = Alepha.create({
      env: {
        LOG_LEVEL: "error",
        DATABASE_URL: ":memory:",
        PUBLIC_URL: "https://lore.example.app",
        ...env,
      },
    });
    alepha.with({
      provide: NotificationEmailShellProvider,
      use: LoreEmailShellProvider,
    });
    bootLore(alepha, ["api"]);
    const testTemplates = alepha.inject(TestFragmentTemplates);
    await alepha.start();
    return {
      alepha,
      testTemplates,
      mail: alepha.inject(MemoryEmailProvider),
    };
  };

  it("wraps UserNotifications.signInCode in LoreEmailLayout with code intact, clean text, and no unsubscribe footer", async ({
    expect,
  }) => {
    const { alepha: app, mail } = await setup();
    const userNotifications = app.inject(UserNotifications);

    await userNotifications.signInCode.push({
      contact: "alice@example.app",
      variables: {
        email: "alice@example.app",
        code: "AB12CD",
        expiresInMinutes: 10,
        appName: "Lore",
      },
      inline: true,
    });

    const sent = mail.last;
    expect(sent).toBeDefined();
    expect(sent?.body).toContain("lore-card");
    expect(sent?.body).toContain("lore-fragment");
    expect(sent?.body).toContain("alepha-email-code");
    expect(sent?.body).toContain(
      "https://lore.example.app/logo-512x512-light.png",
    );
    expect(sent?.body).toContain("AB12CD");
    // Preserve e2e extractCode() compatibility (letter-spacing: 8px span).
    expect(sent?.body).toMatch(
      /letter-spacing:\s*8px[^>]*>[\s\n]*AB12CD[\s\n]*</i,
    );
    expect(sent?.body).not.toContain("Unsubscribe");

    // Plain text is derived from the fragment before wrapping (no shell chrome).
    expect(sent?.text).toContain("AB12CD");
    expect(sent?.text).not.toContain("lore-card");
    expect(sent?.text).not.toContain("Unsubscribe");
  });

  it("forwards RTL dir on Arabic UserNotifications emails", async ({
    expect,
  }) => {
    const { alepha: app, mail } = await setup();
    const userNotifications = app.inject(UserNotifications);

    await userNotifications.signInCode.push({
      contact: "ar@example.app",
      lang: "ar",
      variables: {
        email: "ar@example.app",
        code: "XY98ZW",
        expiresInMinutes: 10,
        appName: "Lore",
      },
      inline: true,
    });

    const sent = mail.last;
    expect(sent?.body).toMatch(/<html\b[^>]*lang="ar"/i);
    expect(sent?.body).toMatch(/<html\b[^>]*dir="rtl"/i);
    expect(sent?.body).toContain("XY98ZW");
  });

  it("wraps ApiKeyNotifications.expiring in LoreEmailLayout", async ({
    expect,
  }) => {
    const { alepha: app, mail } = await setup();
    const apiKeyNotifications = app.inject(ApiKeyNotifications);

    await apiKeyNotifications.expiring.push({
      contact: "ops@example.app",
      variables: {
        email: "ops@example.app",
        name: "CI deploy key",
        tokenSuffix: "9f2a",
        daysLeft: 7,
      },
      inline: true,
    });

    const sent = mail.last;
    expect(sent).toBeDefined();
    expect(sent?.body).toContain("lore-card");
    expect(sent?.body).toContain("lore-fragment");
    expect(sent?.body).toContain("CI deploy key");
    expect(sent?.body).toContain("<code>9f2a</code>");
    expect(sent?.body).not.toContain("Unsubscribe");
  });

  it("wraps non-critical fragment templates with an unsubscribeUrl footer when PUBLIC_URL is set", async ({
    expect,
  }) => {
    const { testTemplates, mail } = await setup();

    await testTemplates.weeklyDigest.push({
      contact: "bob@example.app",
      variables: { summary: "Three quests shipped." },
      inline: true,
    });

    const sent = mail.last;
    expect(sent).toBeDefined();
    expect(sent?.body).toContain("lore-card");
    expect(sent?.body).toContain("lore-fragment");
    expect(sent?.body).toContain("Three quests shipped.");
    expect(sent?.body).toContain("Unsubscribe");
    expect(sent?.body).toContain("lore-footer-link");
    expect(sent?.body).toMatch(/href="https:\/\/lore\.example\.app\/[^"]+"/);
    expect(sent?.text).toContain("Three quests shipped.");
    expect(sent?.text).not.toContain("Unsubscribe");
  });

  it("does not double-wrap Lore full-document templates", async ({
    expect,
  }) => {
    const { alepha: app, mail } = await setup();
    const projectEvents = app.inject(ProjectEventNotifications);

    await projectEvents.email.push({
      contact: "member@example.app",
      variables: {
        projectTitle: "Acme",
        title: "Deploy failed",
        text: "Build exited with code 1.",
        href: "/acme/deploys/1",
        url: "https://lore.example.app/acme/deploys/1",
        scope: "project:1",
        manageUrl: "https://lore.example.app/acme/settings/notifications",
        badge: { tone: "error", label: "Failed" },
      },
      inline: true,
    });

    const sent = mail.last;
    expect(sent).toBeDefined();
    expect(sent?.body).toContain("Deploy failed");
    expect(sent?.body).not.toContain('class="lore-fragment"');
    expect(sent?.body.match(/<!DOCTYPE/gi)).toHaveLength(1);
    expect(sent?.body.match(/<html[\s>]/gi)).toHaveLength(1);
  });
});
