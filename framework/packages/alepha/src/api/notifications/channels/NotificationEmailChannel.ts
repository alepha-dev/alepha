import { $inject } from "alepha";
import {
  type EmailAttachment,
  EmailProvider,
  EmailRecipientRejectedError,
  EmailTextRenderer,
} from "alepha/email";

import type { NotificationChannels } from "../primitives/$notification.ts";
import { NotificationEmailShellProvider } from "../providers/NotificationEmailShellProvider.ts";
import { NotificationAttachmentService } from "../services/NotificationAttachmentService.ts";
import { NotificationUnsubscribeService } from "../services/NotificationUnsubscribeService.ts";
import {
  NotificationChannel,
  NotificationRecipientRejectedError,
  type NotificationRendered,
  type NotificationRenderInput,
} from "./NotificationChannel.ts";

/**
 * The `email` block of a template, with its translation already applied.
 */
export type NotificationEmailMessage = NonNullable<
  NotificationChannels<any>["email"]
>;

/**
 * What the email channel hands to its transport.
 *
 * `to` sits beside the contract's `recipient` and holds the same value: the
 * receipt reads `recipient` without knowing which channel wrote it, while
 * `EmailSendOptions` wants a field called `to`. Spelling both is cheaper than
 * a mapping step nobody would remember exists.
 */
export interface NotificationEmailRendered extends NotificationRendered {
  to: string;
  subject: string;
  body: string;
  text: string;
  headers?: Record<string, string>;
  attachments?: EmailAttachment[];
}

/**
 * Email, as the first implementation of the channel contract.
 *
 * Registered by default in `AlephaApiNotifications`' `services[]`, so an app
 * that declares an `email` block changes nothing to get it.
 */
export class NotificationEmailChannel extends NotificationChannel<
  NotificationEmailMessage,
  NotificationEmailRendered
> {
  protected readonly emailProvider = $inject(EmailProvider);
  protected readonly textRenderer = $inject(EmailTextRenderer);
  protected readonly shell = $inject(NotificationEmailShellProvider);
  protected readonly unsubscribeTokens = $inject(
    NotificationUnsubscribeService,
  );
  protected readonly attachmentService = $inject(NotificationAttachmentService);

  public readonly channel = "email";
  public readonly addressable = true;

  /**
   * The transport's class name, not this channel's.
   *
   * A receipt has to keep saying `BrevoEmailProvider`: the channel is an
   * adapter over a swappable transport, and the transport is what an
   * operator is looking for when a message did not arrive.
   */
  public override providerName(): string {
    return this.emailProvider.constructor.name;
  }

  public async render(
    input: NotificationRenderInput<NotificationEmailMessage>,
  ): Promise<NotificationEmailRendered> {
    const { message: email, variables, payload } = input;
    const contact = this.requireContact(payload);

    // A critical template carries no unsubscribe link: there is nothing to
    // opt out of, and offering one would suggest a password reset can be
    // switched off. Undefined also when PUBLIC_URL is unset.
    const unsubscribeUrl = payload.critical
      ? undefined
      : await this.unsubscribeTokens.urlFor({
          contact: contact,
          channel: this.channel,
          category: payload.category,
          template: payload.template,
        });

    // The body sees it as one more variable, so an app can put a visible
    // link in its own footer. The framework never injects markup into a body
    // it does not own.
    const renderVariables = { ...(variables as object), unsubscribeUrl };

    // Resolved here rather than above the unsubscribe block so it sees the
    // same values the body does.
    const subject =
      typeof email.subject === "function"
        ? await email.subject(renderVariables)
        : email.subject;

    const rawBody =
      typeof email.body === "function"
        ? await email.body(renderVariables)
        : email.body;

    // A template's own text always wins. Deriving one when it is absent is
    // what gets every existing template a plain-text part without any of
    // them being rewritten, which is the whole point: an HTML-only message
    // scores worse with every spam filter. Derived from `rawBody` before
    // wrapping so shell chrome and hidden preview filler never pollute it.
    const declared =
      typeof email.text === "function"
        ? await email.text(renderVariables)
        : email.text;
    const text = declared ?? this.textRenderer.fromHtml(rawBody);

    const body = this.isFullDocument(rawBody)
      ? rawBody
      : await this.shell.wrap({
          html: rawBody,
          subject,
          template: payload.template,
          category: payload.category,
          critical: payload.critical === true,
          lang: payload.lang,
          unsubscribeUrl,
        });

    // Framework-set, never caller-set, so there is nothing for the header
    // policy to refuse here. It guards `$email.send()`, where the map does
    // come from a caller.
    const headers = unsubscribeUrl
      ? {
          "List-Unsubscribe": `<${unsubscribeUrl}>`,
          "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
        }
      : undefined;

    // Bytes are fetched here and nowhere earlier. A missing object throws,
    // which fails the send rather than quietly delivering an invoice email
    // with no invoice.
    const attachments = await this.attachmentService.resolve(
      payload.attachments,
    );

    return {
      recipient: contact,
      to: contact,
      subject,
      body,
      text,
      headers,
      attachments,
    };
  }

  /**
   * Whether `html` already represents a complete HTML document rather than a
   * fragment.
   *
   * Strips leading whitespace and leading HTML comments before checking for
   * `<!DOCTYPE` or `<html`, so full-document templates (such as those rendered
   * with `alepha/react/email`) bypass the email shell and are never
   * double-wrapped.
   */
  protected isFullDocument(html: string): boolean {
    const stripped = html.replace(/^(?:\s+|<!--[\s\S]*?-->)+/, "");
    return /^(?:<!DOCTYPE\b|<html[\s>])/i.test(stripped);
  }

  public async send(rendered: NotificationEmailRendered) {
    try {
      return await this.emailProvider.send({
        to: rendered.to,
        subject: rendered.subject,
        body: rendered.body,
        text: rendered.text,
        headers: rendered.headers,
        attachments: rendered.attachments,
      });
    } catch (error) {
      // The provider's permanent refusal, in the sender's own words, so it
      // suppresses the address instead of retrying it.
      if (error instanceof EmailRecipientRejectedError) {
        throw new NotificationRecipientRejectedError(error.message, {
          cause: error,
        });
      }
      throw error;
    }
  }
}
