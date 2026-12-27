import { Alepha } from "alepha";
import {
  EmailMessageRejectedError,
  EmailProvider,
  EmailRecipientRejectedError,
  LocalEmailProvider,
  MemoryEmailProvider,
} from "alepha/email";
import { describe, expect, it } from "vitest";

import { AlephaEmailCloudflare } from "../index.ts";
import {
  type CloudflareEmailBinding,
  CloudflareEmailProvider,
  type CloudflareEmailSendMessage,
  type CloudflareEmailSendResult,
  SEND_EMAIL_DEFAULT_BINDING,
} from "../providers/CloudflareEmailProvider.ts";

// ---------------------------------------------------------------------------------------------------------------------

const EMAIL_FROM = "noreply@example.com";
const ACCOUNT_ID = "acc-123";
const API_TOKEN = "tok-456";

interface RecordedRequest {
  url: string;
  init: RequestInit;
}

/**
 * Captures the REST call instead of performing it. Overriding the single
 * seam the provider exposes keeps the test on real provider code — no
 * global fetch patching, no vi.mock.
 */
class TestCloudflareEmailProvider extends CloudflareEmailProvider {
  public requests: RecordedRequest[] = [];
  public status = 200;
  public payload: unknown = {
    success: true,
    // The REST API's real shape: recipients by outcome, and no id.
    result: {
      delivered: ["user@example.com"],
      permanent_bounces: [],
      queued: [],
    },
  };

  protected override async httpPost(
    url: string,
    init: RequestInit,
  ): Promise<Response> {
    this.requests.push({ url, init });
    return new Response(JSON.stringify(this.payload), {
      status: this.status,
      headers: { "content-type": "application/json" },
    });
  }
}

class FakeBinding implements CloudflareEmailBinding {
  public calls: CloudflareEmailSendMessage[] = [];

  public async send(
    message: CloudflareEmailSendMessage,
  ): Promise<CloudflareEmailSendResult> {
    this.calls.push(message);
    return { messageId: "binding-1" };
  }
}

const setup = async (options?: {
  binding?: CloudflareEmailBinding;
  rest?: boolean;
}) => {
  const alepha = Alepha.create({
    env: {
      EMAIL_FROM,
      ...(options?.rest === false
        ? {}
        : {
            CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID,
            CLOUDFLARE_API_TOKEN: API_TOKEN,
          }),
    },
  });
  if (options?.binding) {
    alepha.set("cloudflare.env", {
      [SEND_EMAIL_DEFAULT_BINDING]: options.binding,
    });
  }
  const provider = alepha.inject(TestCloudflareEmailProvider);
  await alepha.start();
  return { alepha, provider };
};

// ---------------------------------------------------------------------------------------------------------------------

/**
 * Off Workers there is no `SEND_EMAIL` binding, so the provider used to be
 * permanently inert — `send()` threw "binding not initialized". With an
 * account id and an API token it can reach the same service over REST.
 */
describe("CloudflareEmailProvider — REST fallback", () => {
  it("sends over REST when no binding is available", async () => {
    const { provider } = await setup();

    await provider.send({
      to: "user@example.com",
      subject: "Welcome!",
      body: "<p>Hello</p>",
    });

    expect(provider.requests).toHaveLength(1);
    expect(provider.requests[0].url).toBe(
      `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/email/sending/send`,
    );
  });

  it("authorizes the REST call with the API token", async () => {
    const { provider } = await setup();

    await provider.send({
      to: "user@example.com",
      subject: "x",
      body: "<p>x</p>",
    });

    const headers = new Headers(provider.requests[0].init.headers);
    expect(headers.get("authorization")).toBe(`Bearer ${API_TOKEN}`);
    expect(provider.requests[0].init.method).toBe("POST");
  });

  it("sends the same payload the binding path builds", async () => {
    const { provider } = await setup();

    await provider.send({
      to: ["a@example.com", "b@example.com"],
      subject: "Broadcast",
      body: "<p>hi</p>",
    });

    // Test fixture: the body is a string the test just wrote.
    // oxlint-disable-next-line typescript/no-base-to-string
    expect(JSON.parse(String(provider.requests[0].init.body))).toEqual({
      to: ["a@example.com", "b@example.com"],
      from: EMAIL_FROM,
      subject: "Broadcast",
      html: "<p>hi</p>",
    });
  });

  it("prefers the binding when both are configured", async () => {
    const binding = new FakeBinding();
    const { provider } = await setup({ binding });

    await provider.send({
      to: "user@example.com",
      subject: "x",
      body: "<p>x</p>",
    });

    expect(binding.calls).toHaveLength(1);
    expect(provider.requests).toHaveLength(0);
  });

  it("wraps a REST failure as EmailError", async () => {
    const { provider } = await setup();
    provider.status = 403;
    provider.payload = {
      success: false,
      errors: [{ code: 10000, message: "Authentication error" }],
    };

    await expect(
      provider.send({
        to: "user@example.com",
        subject: "x",
        body: "<p>x</p>",
      }),
    ).rejects.toThrow(/Authentication error/);
  });

  it("reports a REST rate limit distinctly", async () => {
    const { provider } = await setup();
    provider.status = 429;
    provider.payload = { success: false, errors: [{ message: "slow down" }] };

    await expect(
      provider.send({
        to: "user@example.com",
        subject: "x",
        body: "<p>x</p>",
      }),
    ).rejects.toThrow(/rate limit/i);
  });

  it("carries no messageId, since REST answers per recipient", async () => {
    const { provider } = await setup();

    const result = await provider.send({
      to: "user@example.com",
      subject: "x",
      body: "<p>x</p>",
    });

    expect(result.messageId).toBeUndefined();
  });

  it("fails when every recipient bounced permanently", async () => {
    const { provider } = await setup();
    provider.payload = {
      success: true,
      result: {
        delivered: [],
        permanent_bounces: ["nobody@example.com"],
        queued: [],
      },
    };

    await expect(
      provider.send({
        to: "nobody@example.com",
        subject: "x",
        body: "<p>x</p>",
      }),
    ).rejects.toThrow(/bounced permanently \(nobody@example.com\)/);
  });

  it("an all-bounced send is a recipient refusal, the typed error a sender stops retrying on", async () => {
    const { provider } = await setup();
    provider.payload = {
      success: true,
      result: {
        delivered: [],
        permanent_bounces: ["nobody@example.com"],
        queued: [],
      },
    };

    await expect(
      provider.send({
        to: "nobody@example.com",
        subject: "x",
        body: "<p>x</p>",
      }),
    ).rejects.toBeInstanceOf(EmailRecipientRejectedError);
  });

  it("REST 10205 (recipient_suppressed) is a recipient refusal, logged at warn", async () => {
    const { alepha, provider } = await setup();
    const levels: string[] = [];
    alepha.events.on("log:entry", ({ entry }) => {
      if (entry.message.includes("suppressed")) levels.push(entry.level);
    });
    provider.status = 400;
    provider.payload = {
      success: false,
      errors: [
        {
          code: 10205,
          message: "email.sending.error.email.recipient_suppressed",
        },
      ],
    };

    await expect(
      provider.send({ to: "gone@example.com", subject: "x", body: "<p>x</p>" }),
    ).rejects.toBeInstanceOf(EmailRecipientRejectedError);
    expect(levels).toEqual(["WARN"]);
  });

  it("REST 10202 (email.invalid) refuses the message for good, and never blames the recipient", async () => {
    const { provider } = await setup();
    provider.status = 400;
    provider.payload = {
      success: false,
      errors: [{ code: 10202, message: "email.sending.error.email.invalid" }],
    };

    const error = await provider
      .send({ to: "a@example.com", subject: "x", body: "<p>x</p>" })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EmailMessageRejectedError);
    expect(error).not.toBeInstanceOf(EmailRecipientRejectedError);
    expect((error as Error).message).toContain("(10202)");
  });

  it("still succeeds when only some recipients bounced", async () => {
    const { provider } = await setup();
    provider.payload = {
      success: true,
      result: {
        delivered: ["a@example.com"],
        permanent_bounces: ["b@example.com"],
        queued: [],
      },
    };

    await expect(
      provider.send({
        to: ["a@example.com", "b@example.com"],
        subject: "x",
        body: "<p>x</p>",
      }),
    ).resolves.toEqual({});
  });

  it("maps display-name EMAIL_FROM to { address, name } and attachments content_type to type for REST", async () => {
    const alepha = Alepha.create({
      env: {
        EMAIL_FROM: "Lore <noreply@lore.alepha.dev>",
        CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID,
        CLOUDFLARE_API_TOKEN: API_TOKEN,
      },
    });
    const provider = alepha.inject(TestCloudflareEmailProvider);
    provider.payload = {
      success: true,
      result: {
        message_id: "<rest-msg-1@lore.alepha.dev>",
        delivered: [],
        queued: ["user@example.com"],
        permanent_bounces: [],
      },
    };
    await alepha.start();

    const result = await provider.send({
      to: "user@example.com",
      subject: "Hello",
      body: "<p>hi</p>",
      attachments: [
        {
          filename: "note.txt",
          content: "hello",
          contentType: "text/plain",
        },
      ],
    });

    // oxlint-disable-next-line typescript/no-base-to-string
    const sent = JSON.parse(String(provider.requests[0].init.body));
    expect(sent.from).toEqual({
      address: "noreply@lore.alepha.dev",
      name: "Lore",
    });
    expect(sent.attachments).toEqual([
      {
        filename: "note.txt",
        content: btoa("hello"),
        type: "text/plain",
      },
    ]);
    expect(result.messageId).toBe("<rest-msg-1@lore.alepha.dev>");
  });

  it("explains both options when neither is configured", async () => {
    const { provider } = await setup({ rest: false });

    await expect(
      provider.send({
        to: "user@example.com",
        subject: "x",
        body: "<p>x</p>",
      }),
    ).rejects.toThrow(/CLOUDFLARE_ACCOUNT_ID/);
  });
});

describe("AlephaEmailCloudflare — module registration", () => {
  it("activates CloudflareEmailProvider off Workers when REST credentials are set", () => {
    const alepha = Alepha.create({
      env: {
        NODE_ENV: "production",
        CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID,
        CLOUDFLARE_API_TOKEN: API_TOKEN,
      },
    }).with(AlephaEmailCloudflare);

    expect(alepha.inject(EmailProvider)).toBeInstanceOf(
      CloudflareEmailProvider,
    );
  });

  it("falls back to LocalEmailProvider off Workers when REST credentials are incomplete", () => {
    const missingToken = Alepha.create({
      env: {
        NODE_ENV: "production",
        CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID,
      },
    }).with(AlephaEmailCloudflare);
    expect(missingToken.inject(EmailProvider)).toBeInstanceOf(
      LocalEmailProvider,
    );

    const missingAccount = Alepha.create({
      env: {
        NODE_ENV: "production",
        CLOUDFLARE_API_TOKEN: API_TOKEN,
      },
    }).with(AlephaEmailCloudflare);
    expect(missingAccount.inject(EmailProvider)).toBeInstanceOf(
      LocalEmailProvider,
    );
  });

  it("keeps MemoryEmailProvider in test mode even when REST credentials are present", () => {
    const alepha = Alepha.create({
      env: {
        NODE_ENV: "test",
        CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID,
        CLOUDFLARE_API_TOKEN: API_TOKEN,
      },
    }).with(AlephaEmailCloudflare);

    expect(alepha.inject(EmailProvider)).toBeInstanceOf(MemoryEmailProvider);
  });

  it("still activates CloudflareEmailProvider on Workers with no REST credentials", () => {
    const alepha = Alepha.create({
      env: {
        NODE_ENV: "production",
        ALEPHA_SERVERLESS: "true",
      },
    }).with(AlephaEmailCloudflare);

    expect(alepha.inject(EmailProvider)).toBeInstanceOf(
      CloudflareEmailProvider,
    );
  });
});
