import { Alepha, z } from "alepha";
import { AlephaApiJobs } from "alepha/api/jobs";
import {
  AlephaEmail,
  EmailError,
  EmailProvider,
  EmailRecipientRejectedError,
  type EmailSendOptions,
  type EmailSendResult,
} from "alepha/email";
import {
  type CloudflareEmailBinding,
  CloudflareEmailProvider,
} from "alepha/email/cloudflare";
import { AlephaOrmTestPostgres } from "alepha/orm";
import { describe, it } from "vitest";

import {
  $notification,
  AlephaApiNotifications,
  NotificationDeliveryService,
  NotificationSenderService,
  NotificationSuppressionService,
} from "../index.ts";

/**
 * #Q4733: Cloudflare refusing an address it has suppressed (repeated
 * bounces, a spam report) is permanent. The provider raises a typed error,
 * and the notification sender suppresses the contact and records a skipped
 * delivery instead of throwing, which retried the job and logged every
 * attempt as an error. A transient failure still throws, so the job still
 * retries it.
 */
const SUPPRESSED_MESSAGE =
  "Cannot send emails to this recipient. This email address has been suppressed due to repeated bounces or because it reported your emails as spam";

/** The binding Cloudflare gives a Worker, answering with `answer`. */
class FakeBindingProvider extends CloudflareEmailProvider {
  public answer: () => Promise<{ messageId: string }> = async () => ({
    messageId: "m1",
  });

  public useBinding() {
    this.binding = {
      send: () => this.answer(),
    } satisfies CloudflareEmailBinding;
  }
}

const cloudflare = async () => {
  const alepha = Alepha.create({
    env: { EMAIL_FROM: "App <noreply@example.com>" },
  });
  alepha.with(FakeBindingProvider);
  await alepha.start();
  const provider = alepha.inject(FakeBindingProvider);
  provider.useBinding();
  return provider;
};

const mail = { to: "gone@example.com", subject: "Hello", body: "<p>Hi</p>" };

describe("CloudflareEmailProvider: a suppressed recipient", () => {
  it("raises the typed permanent error for Cloudflare's suppression refusal", async ({
    expect,
  }) => {
    const provider = await cloudflare();
    provider.answer = async () => {
      throw new Error(SUPPRESSED_MESSAGE);
    };

    const error = await provider.send(mail).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EmailRecipientRejectedError);
    expect((error as Error).message).toContain("suppressed");
  });

  it("keeps a transient failure a plain EmailError", async ({ expect }) => {
    const provider = await cloudflare();
    provider.answer = async () => {
      throw new Error("internal error");
    };

    const error = await provider.send(mail).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EmailError);
    expect(error).not.toBeInstanceOf(EmailRecipientRejectedError);
  });
});

/** An email provider that refuses some addresses for good, fails others. */
class ScriptedEmailProvider extends EmailProvider {
  public sent: string[] = [];
  public calls = 0;

  public async send(options: EmailSendOptions): Promise<EmailSendResult> {
    this.calls++;
    const to = ([options.to].flat()[0] ?? "").toLowerCase();
    if (to.startsWith("gone")) {
      throw new EmailRecipientRejectedError(SUPPRESSED_MESSAGE);
    }
    if (to.startsWith("flaky")) {
      throw new EmailError("Failed to send email: timeout");
    }
    this.sent.push(to);
    return { messageId: `m-${this.calls}` };
  }
}

class Templates {
  readonly notice = $notification({
    name: "rejected-notice",
    critical: true,
    schema: z.object({}),
    email: { subject: "Notice", body: () => "<p>Notice</p>" },
  });
}

const boot = async () => {
  const alepha = Alepha.create()
    .with(AlephaOrmTestPostgres)
    .with({ provide: EmailProvider, use: ScriptedEmailProvider })
    .with(AlephaEmail)
    .with(AlephaApiJobs)
    .with(AlephaApiNotifications);
  alepha.inject(Templates);
  await alepha.start();
  return {
    sender: alepha.inject(NotificationSenderService),
    email: alepha.inject(EmailProvider) as ScriptedEmailProvider,
    suppressions: alepha.inject(NotificationSuppressionService),
    deliveries: alepha.inject(NotificationDeliveryService),
  };
};

const notice = (contact: string) => ({
  type: "email" as const,
  template: "rejected-notice",
  contact,
  critical: true,
  variables: {},
});

describe("NotificationSenderService: a provider's permanent refusal", () => {
  it("suppresses the contact, records a skipped delivery and does not throw", async ({
    expect,
  }) => {
    const { sender, email, suppressions, deliveries } = await boot();
    const executionId = "0b4c6f7e-6f1a-4f3e-9a51-1d2f3c4b5a60";

    const result = await sender.send(notice("Gone@Example.com"), {
      executionId,
    });
    expect(result).toMatchObject({ skipped: "suppressed" });

    const rows = await suppressions.list({ contact: "gone@example.com" });
    expect(rows).toMatchObject([{ channel: "email", reason: "bounced" }]);

    const receipt = await deliveries.findByExecutionId(executionId);
    expect(receipt).toMatchObject({
      status: "skipped",
      skipReason: "suppressed",
    });

    // The next send is skipped up front: the provider is not called again.
    const calls = email.calls;
    expect(await sender.send(notice("gone@example.com"))).toMatchObject({
      skipped: "suppressed",
    });
    expect(email.calls).toBe(calls);
  });

  it("still throws a transient failure, so the job retries it", async ({
    expect,
  }) => {
    const { sender, suppressions } = await boot();

    await expect(sender.send(notice("flaky@example.com"))).rejects.toThrow(
      "timeout",
    );
    expect(await suppressions.list({ contact: "flaky@example.com" })).toEqual(
      [],
    );
  });
});
