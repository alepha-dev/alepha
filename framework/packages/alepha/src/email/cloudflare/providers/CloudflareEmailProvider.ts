import {
  $env,
  $hook,
  $inject,
  Alepha,
  AlephaError,
  RuntimeRulesProvider,
} from "alepha";
import {
  EmailError,
  EmailMessageRejectedError,
  type EmailProvider,
  EmailRecipientRejectedError,
  type EmailSendOptions,
  type EmailSendResult,
} from "alepha/email";
import { $logger } from "alepha/logger";

import { SEND_EMAIL_DEFAULT_BINDING } from "../constants/cloudflareEmailConstants.ts";
import { cloudflareEmailEnvSchema } from "../schemas/cloudflareEmailEnvSchema.ts";

export { SEND_EMAIL_DEFAULT_BINDING };

/**
 * Shape of the Cloudflare Email Sending binding (public beta, 2026-04-16).
 *
 * @see https://developers.cloudflare.com/email-service/
 */
export interface CloudflareEmailBinding {
  send(message: CloudflareEmailSendMessage): Promise<CloudflareEmailSendResult>;
}

export interface CloudflareEmailSendMessage {
  to: string | string[];
  from: string | { email: string; name?: string };
  subject: string;
  html?: string;
  text?: string;
  cc?: string | string[];
  bcc?: string | string[];
  reply_to?: string | string[];
  headers?: Record<string, string>;
  attachments?: Array<{
    filename: string;
    content: string;
    content_type?: string;
    content_id?: string;
  }>;
}

/**
 * What the binding's `send()` resolves to: one id for the whole message
 * (`EmailSendResult` in `@cloudflare/workers-types`), and nothing else.
 *
 * ⚠️ It was once declared `{ id, status }`, a shape the binding never
 * returned: the provider read `result.id`, got `undefined`, and every
 * delivery receipt was written with no `messageId`, so no delivery,
 * bounce or complaint event could ever be matched back to its row.
 *
 * @see https://developers.cloudflare.com/email-service/api/send-emails/workers-api/
 */
export interface CloudflareEmailSendResult {
  messageId: string;
}

/**
 * What the REST API's `result` holds: the recipients grouped by outcome,
 * and no message id at all (unlike the binding).
 *
 * @see https://developers.cloudflare.com/email-service/api/send-emails/rest-api/
 */
export interface CloudflareEmailRestResult {
  message_id?: string;
  delivered?: string[];
  permanent_bounces?: string[];
  queued?: string[];
  suppressed_recipients?: string[];
}

/**
 * Email provider using Cloudflare's Email Sending API.
 *
 * Requires the Workers Paid plan and a verified sender address on the
 * `EMAIL_FROM` domain.
 *
 * Two transports, picked automatically:
 * - **Workers binding** (`SEND_EMAIL`) when running on Workers. Preferred -
 *   no egress and no token to rotate.
 * - **REST API** otherwise, so the same provider keeps working on Node
 *   (`yarn start`, a container, a cron box). Needs
 *   `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_API_TOKEN`.
 *
 * Configuration is provided via environment variables:
 * - `EMAIL_FROM`: Default sender email address
 * - `CLOUDFLARE_ACCOUNT_ID` / `CLOUDFLARE_API_TOKEN`: REST fallback only
 *
 * @example
 * ```toml
 * # wrangler.toml
 * [[send_email]]
 * binding = "SEND_EMAIL"
 * ```
 *
 * @example
 * ```typescript
 * // app.ts
 * import { AlephaEmailCloudflare } from "alepha/email/cloudflare";
 *
 * const app = Alepha.create().with(AlephaEmailCloudflare);
 * ```
 */
export class CloudflareEmailProvider implements EmailProvider {
  /**
   * Stable id the CLI build tasks resolve this provider by, from a separate
   * module graph, to emit the `send_email` binding (see
   * `CloudflareEmailDetector`). Without it the build drops the binding.
   */
  public static readonly id: string = "alepha.email.CloudflareEmailProvider";

  protected readonly alepha = $inject(Alepha);
  protected readonly runtimeRules = $inject(RuntimeRulesProvider);
  /**
   * Cloudflare REST API root, used when no Workers binding is available.
   */
  protected readonly CLOUDFLARE_API_BASE =
    "https://api.cloudflare.com/client/v4";

  protected readonly env = $env(cloudflareEmailEnvSchema);
  protected readonly log = $logger();

  protected binding?: CloudflareEmailBinding;

  protected readonly onStart = $hook({
    on: "start",
    handler: () => {
      // Tolerate boot off-Workers. The provider has to be registered
      // unconditionally so the CF build task can see it and emit the
      // `send_email` binding into wrangler.jsonc — but actually starting
      // on Node (yarn start / yarn dev) would crash because no binding
      // is wired. Warn, don't throw: `send()` falls back to the REST API
      // when CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN are set, and
      // otherwise surfaces an error naming both options.
      const cloudflareEnv = this.alepha.get("cloudflare.env") as
        | Record<string, unknown>
        | undefined;
      if (!cloudflareEnv) {
        if (this.env.CLOUDFLARE_ACCOUNT_ID && this.env.CLOUDFLARE_API_TOKEN) {
          this.log.info("Cloudflare Email Sending OK (REST API)");
          return;
        }
        this.log.warn(
          "Cloudflare Email Sending inert: 'cloudflare.env' not set (not running on Workers).",
        );
        return;
      }

      const binding = cloudflareEnv[SEND_EMAIL_DEFAULT_BINDING] as
        | CloudflareEmailBinding
        | undefined;
      if (!binding) {
        this.log.warn(
          `Cloudflare Email Sending inert: binding '${SEND_EMAIL_DEFAULT_BINDING}' not found in Workers environment.`,
        );
        return;
      }

      this.binding = binding;
      this.log.info("Cloudflare Email Sending OK");
    },
  });

  public async send(options: EmailSendOptions): Promise<EmailSendResult> {
    const { to, subject, body, text, replyTo, headers, attachments } = options;
    if (!this.env.EMAIL_FROM) {
      throw new EmailError(
        "Cannot send email via Cloudflare: EMAIL_FROM env var is not set.",
      );
    }
    this.log.info("Sending email via Cloudflare", { to, subject });

    // The wire interface has declared `text`, `reply_to` and `headers` since
    // the binding shipped; this call simply never populated them.
    const message: CloudflareEmailSendMessage = {
      to: Array.isArray(to) ? to : [to],
      from: this.resolveFrom(this.env.EMAIL_FROM),
      subject,
      html: body,
      text,
      reply_to: replyTo,
      headers,
      attachments: attachments?.length
        ? attachments.map((file) => ({
            filename: file.filename,
            content: this.toBase64(file.content),
            content_type: file.contentType,
            content_id: file.cid,
          }))
        : undefined,
    };

    try {
      // Binding first: on Workers it is the cheaper path (no egress, no
      // token to rotate). REST exists so the same provider still works on
      // Node — `yarn start`, a container, a cron box.
      if (this.binding) {
        this.runtimeRules.recordSubrequest("email");
        const result = await this.binding.send(message);
        const messageId = result?.messageId;
        this.log.info("Email sent successfully via Cloudflare", {
          to,
          subject,
          messageId,
        });
        // One id per message, not per recipient: Cloudflare takes the whole
        // `to` array as a single message (limit 50). It is what a delivery
        // event later names, so it is what the receipt must keep.
        return { messageId };
      }

      /*
       * REST answers per recipient and carries no id, so a delivery event
       * cannot be matched to a receipt on this path. What it does carry is
       * a synchronous hard bounce: when every recipient bounced, nothing was
       * sent, and that is a failure the caller has to see. A permanent one,
       * as the binding's suppression refusal is: every retry bounces the same
       * way, so it is the typed error a sender stops retrying on, logged at
       * warn since nothing is broken on our side.
       */
      const result = await this.sendViaRest(message);
      const recipients = [
        ...[message.to].flat(),
        ...[message.cc ?? []].flat(),
        ...[message.bcc ?? []].flat(),
      ];
      const bounced = result.permanent_bounces ?? [];
      if (bounced.length > 0 && bounced.length >= recipients.length) {
        const refusal = `Cloudflare email bounced permanently (${bounced.join(", ")})`;
        this.log.warn(refusal, { to, subject });
        throw new EmailRecipientRejectedError(refusal);
      }
      if (bounced.length > 0) {
        this.log.warn("Some recipients bounced permanently", {
          subject,
          bounced,
        });
      }
      this.log.info("Email sent successfully via Cloudflare", {
        to,
        subject,
        messageId: result.message_id,
        delivered: result.delivered?.length ?? 0,
        queued: result.queued?.length ?? 0,
      });
      return result.message_id ? { messageId: result.message_id } : {};
    } catch (error) {
      if (error instanceof EmailError) {
        throw error;
      }
      if (this.isSuppressedRecipient(error)) {
        // Permanent: Cloudflare keeps refusing this address. A warn, not an
        // error, and a typed error the notification sender stops retrying on.
        const message = `Cloudflare refuses this recipient (suppressed): ${error instanceof Error ? error.message : String(error)}`;
        this.log.warn(message, { to, subject });
        throw new EmailRecipientRejectedError(message, {
          cause: error instanceof Error ? error : undefined,
        });
      }
      const status = (error as { status?: number })?.status;
      const message =
        status === 429
          ? `Cloudflare email rate limit hit (429): ${error instanceof Error ? error.message : String(error)}`
          : `Failed to send email via Cloudflare: ${error instanceof Error ? error.message : String(error)}`;
      // The Error that is thrown, so this log and the failure it causes
      // are reported once.
      const EmailFailure = this.isRejectedMessage(error)
        ? EmailMessageRejectedError
        : EmailError;
      const emailError = new EmailFailure(message, {
        cause: error instanceof Error ? error : undefined,
      });
      this.log.error(message, { to, subject, error: emailError });
      throw emailError;
    }
  }

  /**
   * Whether Cloudflare refused the send because the recipient is on its
   * suppression list ("Cannot send emails to this recipient. This email
   * address has been suppressed due to repeated bounces or because it
   * reported your emails as spam"), the same answer on every retry.
   *
   * The binding says it in a sentence only; the REST API by its code 10205,
   * `email.sending.error.email.recipient_suppressed`.
   *
   * @see https://developers.cloudflare.com/email-service/api/send-emails/rest-api/
   */
  protected isSuppressedRecipient(error: unknown): boolean {
    if (this.restCodes(error).includes(10205)) {
      return true;
    }
    const message = error instanceof Error ? error.message : String(error);
    return /address has been suppressed|recipient is suppressed|email\.recipient_suppressed/i.test(
      message,
    );
  }

  /**
   * Whether the REST API refused the message as invalid (code 10202,
   * `email.sending.error.email.invalid`), the same answer on every retry.
   * It does not say whether the recipient or the content is at fault, so it
   * is never read as a dead address, and stays logged as an error.
   */
  protected isRejectedMessage(error: unknown): boolean {
    return this.restCodes(error).includes(10202);
  }

  /**
   * The numeric codes of a failed REST call, as `sendViaRest` keeps them on
   * the error it throws. Empty for the binding.
   */
  protected restCodes(error: unknown): number[] {
    return (error as { codes?: number[] } | undefined)?.codes ?? [];
  }

  /**
   * Attachment bytes go on the wire base64'd.
   *
   * Hand-rolled rather than `Buffer`: this provider's whole point is that it
   * runs on workerd.
   */
  protected toBase64(content: Uint8Array | string): string {
    const bytes =
      typeof content === "string" ? new TextEncoder().encode(content) : content;
    let binary = "";
    for (const byte of bytes) {
      binary += String.fromCharCode(byte);
    }
    return btoa(binary);
  }

  /**
   * Map the configured `EMAIL_FROM` to Cloudflare's `from` shape. An RFC 5322
   * display-name form — `Name <addr@host>` (the name may be quoted) — is split
   * into `{ email, name }` so Cloudflare renders the sender's display name
   * (e.g. `Lore <noreply@lore.alepha.dev>` → "Lore"). A bare address is passed
   * through unchanged.
   *
   * The object key is `email` (not `address`) — that is the field the
   * Cloudflare Email Service Workers API expects. Sending `{ address, name }`
   * makes the API reject the message with an opaque "internal error".
   */
  protected resolveFrom(
    value: string,
  ): string | { email: string; name?: string } {
    const match = value.match(/^\s*(.*?)\s*<([^>]+)>\s*$/);
    if (!match) {
      return value.trim();
    }
    const name = match[1].replace(/^"|"$/g, "").trim();
    const email = match[2].trim();
    return name ? { email, name } : { email };
  }

  /**
   * Send through the Email Sending REST API — the off-Workers path.
   *
   * Maps the two wire differences between the Workers `SEND_EMAIL` binding
   * and the REST API:
   * - `from` object: Workers expects `{ email, name }`, REST expects
   *   `{ address, name }` (bare string works on both).
   * - `attachments`: Workers expects `content_type`, REST expects `type`.
   *
   * @see https://developers.cloudflare.com/email-service/api/send-emails/rest-api/
   */
  protected async sendViaRest(
    message: CloudflareEmailSendMessage,
  ): Promise<CloudflareEmailRestResult> {
    const accountId = this.env.CLOUDFLARE_ACCOUNT_ID;
    const apiToken = this.env.CLOUDFLARE_API_TOKEN;
    if (!accountId || !apiToken) {
      throw new AlephaError(
        `Cloudflare Email is not usable: no '${SEND_EMAIL_DEFAULT_BINDING}' binding (not running on Workers) and no REST credentials. Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN to send over the REST API instead.`,
      );
    }

    const restMessage = {
      ...message,
      from:
        typeof message.from === "string"
          ? message.from
          : {
              address: message.from.email,
              ...(message.from.name ? { name: message.from.name } : {}),
            },
      ...(message.attachments
        ? {
            attachments: message.attachments.map(
              ({ content_type, ...rest }) => ({
                ...rest,
                type: content_type,
              }),
            ),
          }
        : {}),
    };

    const response = await this.httpPost(
      `${this.CLOUDFLARE_API_BASE}/accounts/${accountId}/email/sending/send`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${apiToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(restMessage),
      },
    );

    const payload = (await response.json().catch(() => undefined)) as
      | {
          success?: boolean;
          result?: CloudflareEmailRestResult | null;
          errors?: Array<{ code?: number; message?: string }>;
        }
      | undefined;

    if (!response.ok || payload?.success === false) {
      const errors = payload?.errors ?? [];
      const detail =
        errors
          .map((e) =>
            e.message && e.code ? `${e.message} (${e.code})` : e.message,
          )
          .filter(Boolean)
          .join(", ") || `HTTP ${response.status}`;
      // Mirror the binding path's 429 shape so the caller's retry logic
      // does not have to care which transport was used.
      throw Object.assign(
        new AlephaError(detail),
        { codes: errors.flatMap((e) => (e.code ? [e.code] : [])) },
        response.status === 429 ? { status: 429 } : {},
      );
    }

    return payload?.result ?? {};
  }

  /**
   * The single HTTP seam, isolated so tests can substitute it without
   * patching global fetch.
   */
  protected async httpPost(url: string, init: RequestInit): Promise<Response> {
    return fetch(url, init);
  }
}
