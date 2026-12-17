import { Alepha } from "alepha";
import { render } from "alepha/react/email";
import { describe, it } from "vitest";

import {
  LoreEmail,
  LoreEmailButton,
  LoreEmailCallout,
  LoreEmailHeading,
  LoreEmailLayout,
  LoreEmailMeta,
  type LoreEmailRenderContext,
  LoreEmailText,
  type LoreEmailTone,
} from "../src/api/index.ts";

interface SampleEmailProps extends LoreEmailRenderContext {
  lang?: string;
  preview: string;
  projectTitle?: string;
  badge?: { tone: LoreEmailTone; label: string };
}

const SampleEmail = (props: SampleEmailProps) => (
  <LoreEmailLayout
    lang={props.lang}
    baseUrl={props.baseUrl}
    preview={props.preview}
    projectTitle={props.projectTitle}
    badge={props.badge}
    footer={
      <LoreEmailMeta
        text="You receive this because of your project settings."
        links={[
          {
            label: "Manage notifications",
            href: "https://lore.example/acme/settings/notifications?mine=1",
          },
          {
            label: "Unsubscribe",
            href: "https://lore.example/unsubscribe/token",
          },
        ]}
      />
    }
  >
    <LoreEmailHeading>Build failed</LoreEmailHeading>
    <LoreEmailText>The production deployment did not start.</LoreEmailText>
    <LoreEmailCallout tone="error">Health check timed out</LoreEmailCallout>
    <LoreEmailCallout tone="neutral">
      Retried once automatically
    </LoreEmailCallout>
    <LoreEmailButton href="https://lore.example/acme/apps/web">
      Open in Lore →
    </LoreEmailButton>
  </LoreEmailLayout>
);

describe("LoreEmailLayout", () => {
  it("renders XHTML doctype, lang, preview, dark-mode CSS, color-scheme metas and logo pair", async ({
    expect,
  }) => {
    const html = await render(SampleEmail)({
      lang: "fr",
      baseUrl: "https://lore.example/",
      preview: "Production deployment failed on web",
      projectTitle: "Acme",
      badge: { tone: "error", label: "Deploy failed" },
    });

    expect(html.startsWith("<!DOCTYPE html PUBLIC")).toBe(true);
    expect(html).toContain("XHTML 1.0 Transitional");
    expect(html).toMatch(/<html\b[^>]*lang="fr"/);
    expect(html).toContain("Production deployment failed on web");
    expect(html).toContain("https://lore.example/logo-512x512-light.png");
    expect(html).toContain("https://lore.example/logo-512x512.png");
    expect(html).toContain("lore-logo-light");
    expect(html).toContain("lore-logo-dark");
    expect(html).toContain("mso-hide:all");
    expect(html).toContain('name="color-scheme" content="light dark"');
    expect(html).toContain(
      'name="supported-color-schemes" content="light dark"',
    );
    expect(html).toContain("@media (prefers-color-scheme: dark)");
    expect(html).toContain("lore-badge-error");
    expect(html).toContain("lore-callout-error");
    expect(html).toContain("lore-callout-neutral");
    expect(html).toContain("lore-cta");
    expect(html).toContain("Manage notifications");
    expect(html).toContain("Unsubscribe");
    expect(html).not.toContain('rel="preload"');
    expect(html).not.toContain('as="image"');
  });

  it("omits both logo img tags when baseUrl is empty while keeping the LORE wordmark", async ({
    expect,
  }) => {
    const html = await render(SampleEmail)({
      baseUrl: "",
      preview: "Plain preview",
      projectTitle: "Acme",
    });

    expect(html).toMatch(/<html\b[^>]*lang="en"/);
    expect(html).toContain("LORE");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("logo-512x512");
  });

  it("applies the matching class for every badge tone", async ({ expect }) => {
    const tones: LoreEmailTone[] = ["error", "warning", "success", "neutral"];

    for (const tone of tones) {
      const html = await render(SampleEmail)({
        baseUrl: "https://lore.example",
        preview: "Tone check",
        badge: { tone, label: `Label ${tone}` },
      });

      expect(html).toContain(`lore-badge-${tone}`);
      expect(html).toContain(`Label ${tone}`);
    }
  });

  it("escapes markup in projectTitle", async ({ expect }) => {
    const html = await render(SampleEmail)({
      baseUrl: "https://lore.example",
      preview: "Escape check",
      projectTitle: '<script>alert("xss")</script> & co',
    });

    expect(html).not.toContain("<script>");
    expect(html).toContain(
      "&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;",
    );
    expect(html).toContain("&amp; co");
  });

  it("injects PUBLIC_URL with trailing slashes stripped via LoreEmail.render", async ({
    expect,
  }) => {
    const alepha = Alepha.create({
      env: { PUBLIC_URL: "https://lore.example///" },
    });
    const emails = alepha.inject(LoreEmail);
    const body = emails.render(SampleEmail);

    const html = await body({
      preview: "Injected base URL",
      projectTitle: "Acme",
    });

    expect(html).toContain("https://lore.example/logo-512x512-light.png");
    expect(html).toContain("https://lore.example/logo-512x512.png");
    expect(html).not.toContain("https://lore.example//logo");
  });

  it("omits logos via LoreEmail.render when PUBLIC_URL is unset", async ({
    expect,
  }) => {
    const alepha = Alepha.create({
      env: { PUBLIC_URL: "" },
    });
    const emails = alepha.inject(LoreEmail);
    const body = emails.render(SampleEmail);

    const html = await body({
      preview: "No public URL",
      projectTitle: "Acme",
    });

    expect(html).not.toContain("<img");
    expect(html).toContain("LORE");
  });
});
