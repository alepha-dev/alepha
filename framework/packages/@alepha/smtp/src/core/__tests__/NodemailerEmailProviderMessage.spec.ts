import { Alepha } from "alepha";
import type { EmailSendOptions } from "alepha/email";
import { describe, it } from "vitest";

import {
  NodemailerEmailProvider,
  type SmtpMail,
  type SmtpTransporter,
} from "../providers/NodemailerEmailProvider.ts";

class RecordingProvider extends NodemailerEmailProvider {
  public readonly sent: SmtpMail[] = [];

  protected override createTransporter(): SmtpTransporter {
    return {
      sendMail: async (mail) => {
        this.sent.push(mail);
        return { messageId: `smtp-${this.sent.length}`, response: "250 OK" };
      },
      verify: async () => true,
      close: () => {},
    };
  }
}

/**
 * What the provider hands to nodemailer: the contract `alepha/email`'s
 * conformance suite asks of its own providers. Each fixture differs from what
 * a wrong mapping would give: the text is not the html body, `replyTo` is not
 * the sender, and the header name is mixed case.
 */
describe("NodemailerEmailProvider's message", () => {
  const send = async (options: Partial<EmailSendOptions> = {}) => {
    const alepha = Alepha.create({
      env: {
        EMAIL_HOST: "smtp.example.com",
        EMAIL_FROM: "noreply@example.com",
      },
    });
    const provider = alepha.inject(RecordingProvider);
    await alepha.start();
    const result = await provider.send({
      to: "recipient@example.com",
      subject: "Hello",
      body: "<p>Hello</p>",
      ...options,
    });
    return { result, mail: provider.sent.at(-1) };
  };

  it("carries a text part distinct from the html body", async ({ expect }) => {
    const { mail } = await send({ text: "Hello in plain text" });

    expect(mail?.html).toBe("<p>Hello</p>");
    expect(mail?.text).toBe("Hello in plain text");
  });

  it("carries a replyTo that differs from the sender", async ({ expect }) => {
    const { mail } = await send({ replyTo: "support@example.org" });

    expect(mail?.from).toBe("noreply@example.com");
    expect(mail?.replyTo).toBe("support@example.org");
  });

  it("keeps the case of a custom header's name", async ({ expect }) => {
    const { mail } = await send({
      headers: { "List-Unsubscribe": "<https://example.com/u/abc>" },
    });

    expect(mail?.headers).toEqual({
      "List-Unsubscribe": "<https://example.com/u/abc>",
    });
  });

  it("omits text, replyTo and headers when none is given", async ({
    expect,
  }) => {
    const { mail } = await send();

    expect(mail?.text).toBeUndefined();
    expect(mail?.replyTo).toBeUndefined();
    expect(mail?.headers).toBeUndefined();
  });

  it("returns the transport's messageId", async ({ expect }) => {
    const { result } = await send();

    expect(result.messageId).toBe("smtp-1");
  });
});
