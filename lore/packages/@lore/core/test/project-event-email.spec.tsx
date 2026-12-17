import { Alepha } from "alepha";
import { describe, it } from "vitest";

import { LoreEmail } from "../src/api/notifications/email/LoreEmail.ts";
import { ProjectEventEmail } from "../src/api/notifications/email/ProjectEventEmail.tsx";
import { ProjectEventNotifications } from "../src/api/notifications/ProjectEventNotifications.ts";

describe("ProjectEventEmail", () => {
  const renderWith = (publicUrl = "https://lore.example") => {
    const alepha = Alepha.create({
      env: { PUBLIC_URL: publicUrl, LOG_LEVEL: "silent" },
    });
    const emails = alepha.inject(LoreEmail);
    const notifications = alepha.inject(ProjectEventNotifications);
    return {
      renderHtml: emails.render(ProjectEventEmail),
      renderText: notifications.email.options.email!.text as (
        vars: any,
      ) => string,
    };
  };

  it("renders an error-badged event with error pill, error callout, manage link and unsubscribe link", async ({
    expect,
  }) => {
    const { renderHtml, renderText } = renderWith();
    const vars = {
      projectTitle: "Acme",
      title: "Website is down",
      text: "https://example.app/health: connection timed out.",
      href: "/acme/monitors/m1",
      url: "https://lore.example/acme/monitors/m1",
      scope: "project:1",
      badge: { tone: "error" as const, label: "Monitor down" },
      manageUrl: "https://lore.example/acme/settings/notifications?mine=1",
      unsubscribeUrl: "https://lore.example/notifications/unsubscribe?token=t1",
    };

    const html = await renderHtml(vars);
    const text = renderText(vars);

    expect(html.startsWith("<!DOCTYPE html PUBLIC")).toBe(true);
    expect(html).toContain("lore-badge-error");
    expect(html).toContain("Monitor down");
    expect(html).toContain("lore-callout-error");
    expect(html).toContain("Website is down");
    expect(html).toContain("connection timed out.");
    expect(html).toContain("https://lore.example/acme/monitors/m1");
    expect(html).toContain("Manage notifications");
    expect(html).toContain(
      "https://lore.example/acme/settings/notifications?mine=1",
    );
    expect(html).toContain("Unsubscribe");
    expect(html).toContain(
      "https://lore.example/notifications/unsubscribe?token=t1",
    );
    expect(html).toContain("https://lore.example/logo-512x512-light.png");

    expect(text).toContain("connection timed out.");
    expect(text).toContain(
      "Open in Lore: https://lore.example/acme/monitors/m1",
    );
    expect(text).toContain(
      "Manage notifications: https://lore.example/acme/settings/notifications?mine=1",
    );
    expect(text).toContain(
      "Unsubscribe: https://lore.example/notifications/unsubscribe?token=t1",
    );
  });

  it("renders a success-badged event with success pill and neutral callout", async ({
    expect,
  }) => {
    const { renderHtml } = renderWith();
    const html = await renderHtml({
      projectTitle: "Acme",
      title: "web deployed to production",
      text: "Tag v1.4.0 is live.",
      href: "/acme/apps/web",
      url: "https://lore.example/acme/apps/web",
      scope: "project:1",
      badge: { tone: "success", label: "Deployed" },
      manageUrl: "https://lore.example/acme/settings/notifications?mine=1",
    });

    expect(html).toContain('class="lore-badge-success"');
    expect(html).toContain("Deployed");
    expect(html).toContain('class="lore-callout-neutral"');
    expect(html).not.toContain('class="lore-callout-error"');
    expect(html).not.toContain("Unsubscribe");
  });

  it("renders an unbadged event with no pill and a neutral callout", async ({
    expect,
  }) => {
    const { renderHtml } = renderWith();
    const html = await renderHtml({
      projectTitle: "Acme",
      title: "New quest #Q42: Fix cache",
      text: "Filed in api.",
      href: "/acme/quests/42",
      url: "https://lore.example/acme/quests/42",
      scope: "project:1",
      manageUrl: "https://lore.example/acme/settings/notifications?mine=1",
    });

    expect(html).not.toContain('class="lore-badge-');
    expect(html).toContain('class="lore-callout-neutral"');
    expect(html).toContain("Filed in api.");
  });

  it("escapes markup in projectTitle and title", async ({ expect }) => {
    const { renderHtml } = renderWith();
    const html = await renderHtml({
      projectTitle: '<script>alert("p")</script>',
      title: '<img src=x onerror="alert(1)">',
      text: "Plain text",
      href: "/acme/quests/1",
      url: "https://lore.example/acme/quests/1",
      scope: "project:1",
    });

    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;script&gt;alert(&quot;p&quot;)&lt;/script&gt;");
  });

  it("renders queued pre-deploy payloads missing badge and manageUrl", async ({
    expect,
  }) => {
    const { renderHtml, renderText } = renderWith("");
    const vars = {
      projectTitle: "Acme",
      title: "Website is down",
      text: "Connection refused.",
      href: "/acme/monitors/m1",
      url: "https://lore.example/acme/monitors/m1",
      scope: "project:1",
    };

    const html = await renderHtml(vars);
    const text = renderText(vars);

    expect(html).not.toContain('class="lore-badge-');
    expect(html).not.toContain("Manage notifications");
    expect(html).not.toContain("<img");
    expect(html).toContain("notification settings.");
    expect(text).not.toContain("Manage notifications:");
    expect(text).toContain("notification settings.");
  });
});
