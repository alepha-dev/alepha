import { Alepha, z } from "alepha";
import { AlephaApiJobs } from "alepha/api/jobs";
import { AlephaEmail, MemoryEmailProvider } from "alepha/email";
import { AlephaOrmTestPostgres } from "alepha/orm";
import { render } from "alepha/react/email";
import { AlephaSms } from "alepha/sms";
import { describe, it } from "vitest";

import {
  $notification,
  AlephaApiNotifications,
  type NotificationEmailShellInput,
  NotificationEmailShellProvider,
  NotificationSenderService,
} from "../index.ts";

interface FullDocProps {
  name: string;
}

const FullDocTemplate = (props: FullDocProps) => (
  <html lang="en">
    <body>
      <h1>Full doc for {props.name}</h1>
    </body>
  </html>
);

interface ReactShellProps {
  html: string;
  subject: string;
  lang?: string;
  unsubscribeUrl?: string;
}

const ReactShell = (props: ReactShellProps) => (
  <html lang={props.lang ?? "en"}>
    <body>
      <div style={{ display: "none" }}>Hidden preview filler</div>
      <header>ACME BRAND HEADER</header>
      <main dangerouslySetInnerHTML={{ __html: props.html }} />
      <footer>
        ACME BRAND FOOTER
        {props.unsubscribeUrl ? (
          <a href={props.unsubscribeUrl}>Unsubscribe</a>
        ) : null}
      </footer>
    </body>
  </html>
);

class Templates {
  readonly fragment = $notification({
    name: "shell-fragment",
    category: "updates",
    schema: z.object({ name: z.text() }),
    email: {
      subject: (v) => `Hello ${v.name}`,
      body: (v) => `<h1>Hello ${v.name}</h1><p>Welcome aboard.</p>`,
    },
    translations: {
      fr: {
        email: {
          subject: (v) => `Bonjour ${v.name}`,
          body: (v) => `<h1>Bonjour ${v.name}</h1><p>Bienvenue.</p>`,
        },
      },
    },
  });

  readonly criticalFragment = $notification({
    name: "shell-critical",
    category: "security",
    critical: true,
    schema: z.object({ code: z.text() }),
    email: {
      subject: "Your code",
      body: (v) => `<p>Code: <strong>${v.code}</strong></p>`,
    },
  });

  readonly explicitText = $notification({
    name: "shell-explicit-text",
    schema: z.object({ name: z.text() }),
    email: {
      subject: "Explicit text",
      body: (v) => `<p>HTML for ${v.name}</p>`,
      text: (v) => `Custom plain text for ${v.name}`,
    },
  });

  readonly doctypeDoc = $notification({
    name: "shell-doctype",
    schema: z.object({ name: z.text() }),
    email: {
      subject: "Doctype doc",
      body: (v) =>
        `<!DOCTYPE html><html><body><p>Doctype ${v.name}</p></body></html>`,
    },
  });

  readonly htmlDoc = $notification({
    name: "shell-html-tag",
    schema: z.object({ name: z.text() }),
    email: {
      subject: "HTML doc",
      body: (v) =>
        `\n  <!-- leading comment -->\n  <!-- second -->\n  <html lang="en"><body><p>Bare html ${v.name}</p></body></html>`,
    },
  });

  readonly reactDoc = $notification({
    name: "shell-react-doc",
    schema: z.object({ name: z.text() }),
    email: {
      subject: "React doc",
      body: render(FullDocTemplate),
    },
  });
}

class RecordingSyncShell extends NotificationEmailShellProvider {
  public readonly calls: NotificationEmailShellInput[] = [];

  public override wrap(input: NotificationEmailShellInput): string {
    this.calls.push(input);
    const footer = input.unsubscribeUrl
      ? `<footer><a href="${input.unsubscribeUrl}">Unsubscribe</a></footer>`
      : "";
    return `<!DOCTYPE html><html lang="${input.lang ?? "en"}"><body><header>SHELL CHROME</header>${input.html}${footer}</body></html>`;
  }
}

class AsyncReactShell extends NotificationEmailShellProvider {
  public readonly calls: NotificationEmailShellInput[] = [];

  public override async wrap(
    input: NotificationEmailShellInput,
  ): Promise<string> {
    this.calls.push(input);
    return await render(ReactShell)({
      html: input.html,
      subject: input.subject,
      lang: input.lang,
      unsubscribeUrl: input.unsubscribeUrl,
    });
  }
}

const waitForMail = async (mail: MemoryEmailProvider, expected = 1) => {
  const deadline = Date.now() + 2000;
  while (mail.records.length < expected && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 25));
  }
};

const boot = async (options?: {
  shell?: new () => NotificationEmailShellProvider;
  env?: Record<string, string>;
}) => {
  let alepha = Alepha.create({
    env: {
      LOG_LEVEL: "error",
      ...options?.env,
    },
  })
    .with(AlephaOrmTestPostgres)
    .with(AlephaEmail)
    .with(AlephaSms)
    .with(AlephaApiJobs);

  if (options?.shell) {
    alepha = alepha.with({
      provide: NotificationEmailShellProvider,
      use: options.shell,
    });
  }

  alepha = alepha.with(AlephaApiNotifications);
  const templates = alepha.inject(Templates);
  await alepha.start();

  return { alepha, templates };
};

describe("NotificationEmailShellProvider", () => {
  it("passes fragments through unchanged with the default no-op provider", async ({
    expect,
  }) => {
    const { alepha } = await boot();
    const sender = alepha.inject(NotificationSenderService);

    const rendered = await sender.render({
      type: "email",
      template: "shell-fragment",
      contact: "alice@example.com",
      variables: { name: "Alice" },
      category: "updates",
    });

    expect(rendered.body).toBe("<h1>Hello Alice</h1><p>Welcome aboard.</p>");
    expect(rendered.text).toContain("Hello Alice");
    expect(rendered.text).toContain("Welcome aboard.");
  });

  it("wraps fragments with a sync custom shell and passes all metadata", async ({
    expect,
  }) => {
    const { alepha, templates } = await boot({
      shell: RecordingSyncShell,
      env: { PUBLIC_URL: "https://acme.example.com" },
    });
    const shell = alepha.inject(RecordingSyncShell);
    const mail = alepha.inject(MemoryEmailProvider);

    await templates.fragment.push({
      contact: "alice@example.com",
      variables: { name: "Alice" },
      lang: "fr",
    });
    await templates.criticalFragment.push({
      contact: "alice@example.com",
      variables: { code: "654321" },
    });
    await waitForMail(mail, 2);

    expect(shell.calls).toHaveLength(2);

    const nonCriticalCall = shell.calls.find(
      (c) => c.template === "shell-fragment",
    );
    expect(nonCriticalCall).toBeDefined();
    expect(nonCriticalCall?.html).toBe(
      "<h1>Bonjour Alice</h1><p>Bienvenue.</p>",
    );
    expect(nonCriticalCall?.subject).toBe("Bonjour Alice");
    expect(nonCriticalCall?.category).toBe("updates");
    expect(nonCriticalCall?.critical).toBe(false);
    expect(nonCriticalCall?.lang).toBe("fr");
    expect(nonCriticalCall?.unsubscribeUrl).toMatch(
      /^https:\/\/acme\.example\.com\//,
    );

    const criticalCall = shell.calls.find(
      (c) => c.template === "shell-critical",
    );
    expect(criticalCall).toBeDefined();
    expect(criticalCall?.html).toBe("<p>Code: <strong>654321</strong></p>");
    expect(criticalCall?.subject).toBe("Your code");
    expect(criticalCall?.category).toBe("security");
    expect(criticalCall?.critical).toBe(true);
    expect(criticalCall?.unsubscribeUrl).toBeUndefined();

    const nonCriticalMail = mail.records.find(
      (m) => m.subject === "Bonjour Alice",
    );
    expect(nonCriticalMail?.body).toContain("SHELL CHROME");
    expect(nonCriticalMail?.body).toContain("Bonjour Alice");
    expect(nonCriticalMail?.body).toContain("Unsubscribe");

    const criticalMail = mail.records.find((m) => m.subject === "Your code");
    expect(criticalMail?.body).toContain("SHELL CHROME");
    expect(criticalMail?.body).toContain("654321");
    expect(criticalMail?.body).not.toContain("Unsubscribe");
  });

  it("wraps fragments with an async alepha/react/email shell end-to-end", async ({
    expect,
  }) => {
    const { alepha, templates } = await boot({
      shell: AsyncReactShell,
      env: { PUBLIC_URL: "https://acme.example.com" },
    });
    const mail = alepha.inject(MemoryEmailProvider);

    await templates.fragment.push({
      contact: "bob@example.com",
      variables: { name: "Bob" },
    });
    await waitForMail(mail, 1);

    expect(mail.records).toHaveLength(1);
    const sent = mail.records[0];
    expect(sent.body).toMatch(/^<!DOCTYPE html/i);
    expect(sent.body).toContain("ACME BRAND HEADER");
    expect(sent.body).toContain("<h1>Hello Bob</h1><p>Welcome aboard.</p>");
    expect(sent.body).toContain("ACME BRAND FOOTER");
    expect(sent.body).toContain("Unsubscribe");
  });

  it("bypasses wrap() for full HTML documents and alepha/react/email templates", async ({
    expect,
  }) => {
    const { alepha } = await boot({ shell: RecordingSyncShell });
    const shell = alepha.inject(RecordingSyncShell);
    const sender = alepha.inject(NotificationSenderService);

    const doctypeRendered = await sender.render({
      type: "email",
      template: "shell-doctype",
      contact: "carol@example.com",
      variables: { name: "Carol" },
    });
    const htmlRendered = await sender.render({
      type: "email",
      template: "shell-html-tag",
      contact: "carol@example.com",
      variables: { name: "Carol" },
    });
    const reactRendered = await sender.render({
      type: "email",
      template: "shell-react-doc",
      contact: "carol@example.com",
      variables: { name: "Carol" },
    });

    expect(shell.calls).toHaveLength(0);
    expect(doctypeRendered.body).toContain("Doctype Carol");
    expect(doctypeRendered.body).not.toContain("SHELL CHROME");
    expect(htmlRendered.body).toContain("Bare html Carol");
    expect(htmlRendered.body).not.toContain("SHELL CHROME");
    expect(reactRendered.body).toContain("Full doc for ");
    expect(reactRendered.body).toContain("Carol");
    expect(reactRendered.body).not.toContain("SHELL CHROME");
    expect(reactRendered.body?.match(/<!DOCTYPE/gi)).toHaveLength(1);
    expect(reactRendered.body?.match(/<html[\s>]/gi)).toHaveLength(1);
  });

  it("derives plain text before wrapping and preserves explicit email.text", async ({
    expect,
  }) => {
    const { alepha } = await boot({ shell: AsyncReactShell });
    const sender = alepha.inject(NotificationSenderService);

    const derived = await sender.render({
      type: "email",
      template: "shell-fragment",
      contact: "dave@example.com",
      variables: { name: "Dave" },
    });

    expect(derived.body).toContain("ACME BRAND HEADER");
    expect(derived.body).toContain("Hidden preview filler");
    expect(derived.text).toContain("Hello Dave");
    expect(derived.text).toContain("Welcome aboard.");
    expect(derived.text).not.toContain("ACME BRAND HEADER");
    expect(derived.text).not.toContain("ACME BRAND FOOTER");
    expect(derived.text).not.toContain("Hidden preview filler");

    const explicit = await sender.render({
      type: "email",
      template: "shell-explicit-text",
      contact: "dave@example.com",
      variables: { name: "Dave" },
    });

    expect(explicit.body).toContain("ACME BRAND HEADER");
    expect(explicit.text).toBe("Custom plain text for Dave");
  });

  it("returns wrapped body and clean unwrapped text through sender.render() preview path", async ({
    expect,
  }) => {
    const { alepha } = await boot({ shell: RecordingSyncShell });
    const sender = alepha.inject(NotificationSenderService);

    const preview = await sender.render({
      type: "email",
      template: "shell-fragment",
      contact: "erin@example.com",
      variables: { name: "Erin" },
      category: "updates",
    });

    expect(preview.body).toContain("SHELL CHROME");
    expect(preview.body).toContain("<h1>Hello Erin</h1><p>Welcome aboard.</p>");
    expect(preview.text).toContain("Hello Erin");
    expect(preview.text).not.toContain("SHELL CHROME");
  });
});
