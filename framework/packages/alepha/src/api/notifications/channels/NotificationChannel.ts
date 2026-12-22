import { $error, AlephaError } from "alepha";

import type { NotificationPayload } from "../schemas/notificationPayloadSchema.ts";

/**
 * Thrown by a channel's `send()` when its provider refuses the recipient for
 * good (an address on the provider's own suppression list).
 *
 * The sender treats it as an answer, not a failure: it suppresses the
 * contact, writes a `skipped` receipt and returns, so the job ends `ok` and
 * never retries a send that can only fail again. Channel-agnostic on purpose:
 * each channel maps its own provider's permanent refusal onto it.
 */
export const NotificationRecipientRejectedError = $error({
  name: "NOTIFICATION_RECIPIENT_REJECTED",
  message: "The provider refuses this recipient permanently",
});

export type NotificationRecipientRejectedError = InstanceType<
  typeof NotificationRecipientRejectedError
>;

/**
 * What a channel produced for one message.
 *
 * The base fields are the only ones anything outside the channel reads: the
 * sender writes them into the delivery receipt, and the admin preview
 * returns them as-is. A channel that needs to carry more (an email's
 * headers, a sink's resolved webhook) widens `R` with its own fields, which
 * stay private to the channel by construction, since no caller ever looks
 * past this interface.
 */
export interface NotificationRendered {
  /**
   * Who or where this went, written straight into the receipt's `contact`
   * column, which is `NOT NULL`.
   *
   * An addressable channel returns the contact it was given; a sink returns
   * `<channel>:<destination>`, e.g. `discord:releases`. One field, so the
   * sender never has to branch on the kind of channel it is talking to.
   */
  recipient: string;
  /**
   * What the receipt stores and the preview shows as the message's title.
   * Absent on a channel that has no notion of one.
   */
  subject?: string | null;
  /**
   * The message itself: HTML for email, the text for sms and for sinks.
   */
  body?: string | null;
  /**
   * The plain-text alternative, when the channel has both.
   */
  text?: string | null;
}

/**
 * Everything a channel needs to render, resolved by the sender.
 */
export interface NotificationRenderInput<M> {
  /**
   * The channel's own option block, taken from the template with the
   * `translations` entry for the payload's language already applied.
   */
  message: M;
  /**
   * The template's variables, as pushed.
   */
  variables: Record<string, unknown>;
  /**
   * The queued payload, for anything the channel needs beyond the
   * variables: the contact, the category, and `critical`.
   */
  payload: NotificationPayload;
}

/**
 * One delivery channel, and the extension point of the whole module.
 *
 * A channel is a **service**, not a primitive: it has dependencies (an http
 * client, an options atom, a boot-time config check) and this codebase
 * models transports as services. Discovery is `alepha.services()`.
 *
 * ⚠️ **A channel must be listed in its module's `services[]`.**
 * `alepha.services()` walks the registry and filters on `instanceof`, so it
 * sees *instantiated* services only: a channel that is exported but never
 * injected is invisible, and the symptom is the boot check refusing a
 * template that declares your own channel.
 *
 * ## What a plugin has to declare
 *
 * A channel is three things, not one: the class below, the option block a
 * template writes, and, for a sink, the fact that it is one. The last two are
 * declaration merges, and they belong in the package's single entry point,
 * because an augmentation only applies where it is in scope.
 *
 * ```ts
 * declare module "alepha/api/notifications" {
 *   interface NotificationChannels<V> {
 *     discord?: { to?: string; message: (v: V) => string | Promise<string> };
 *   }
 *   interface NotificationSinkChannels {
 *     discord: true;
 *   }
 * }
 * ```
 *
 * Declaring only the first compiles, and then `push()` keeps demanding a
 * `contact` for a message going to a chatroom.
 *
 * ## Two members that look optional and are not
 *
 * `render()` must return a **`recipient`**. It is not decoration: the sender
 * writes it straight into `notification_deliveries.contact`, which is
 * `NOT NULL`, and it is the only reason the sender never has to ask what kind
 * of channel it is talking to. An addressable channel returns the contact it
 * was given; a sink returns `<channel>:<destination>`.
 *
 * **`providerName()`** should be overridden by any channel that is an adapter
 * over a swappable transport, to name that transport. The default is the
 * channel's own class name, which is right for a channel that IS its
 * transport and wrong for one that wraps a provider: without the override,
 * every receipt records `NotificationEmailChannel` where an operator is
 * looking for `BrevoEmailProvider`. Nothing asserts on that field by default,
 * so getting it wrong degrades the audit trail silently.
 *
 * @example A sink channel in a plugin package
 * ```ts
 * export class DiscordNotificationChannel extends NotificationChannel<DiscordMessage> {
 *   public readonly channel = "discord";
 *   public readonly addressable = false;
 *
 *   public async render(input: NotificationRenderInput<DiscordMessage>) {
 *     const to = input.message.to ?? "default";
 *     return { recipient: `discord:${to}`, body: await resolve(input) };
 *   }
 *
 *   public async send(rendered: DiscordRendered) {
 *     // POST to the webhook
 *     return {};
 *   }
 * }
 * ```
 */
export abstract class NotificationChannel<
  M = unknown,
  R extends NotificationRendered = NotificationRendered,
> {
  /**
   * The channel's name, and the key a template declares it under:
   * `$notification({ discord: { ... } })` is served by the channel whose
   * `channel` is `"discord"`.
   *
   * It is also what lands in `notification_deliveries.channel`, so it is a
   * short identifier, never prose.
   */
  abstract readonly channel: string;

  /**
   * Whether this channel delivers to a **person** or to a **place**.
   *
   * `true` keeps the whole gate: the suppression list, then the app's
   * preference provider. The unsubscribe token and its `List-Unsubscribe`
   * headers are not part of it: the email channel alone mints them.
   *
   * `false` is a sink: it fires at a destination named in the template, so
   * there is nobody to suppress and nothing to opt out of. Running the gate
   * on a destination name would let a bounce on somebody's address silence
   * an ops alert.
   */
  abstract readonly addressable: boolean;

  /**
   * Produce the message without sending it.
   *
   * Split from {@link send} because the admin preview renders without
   * sending. There is no target parameter: an addressable channel's
   * recipient is on the payload, and a sink's destination comes from its own
   * option block.
   */
  abstract render(input: NotificationRenderInput<M>): Promise<R>;

  /**
   * Hand the rendered message to the transport.
   *
   * Throwing is how a failure is reported: the caller writes a `failed`
   * receipt and rethrows, so the job records the error and retries.
   */
  abstract send(rendered: R): Promise<{ messageId?: string }>;

  /**
   * Say that this message cannot be delivered, before anything is rendered.
   *
   * The sender consults it after the gate and before {@link render}, for
   * every channel, sinks included: a sink can be misconfigured too, and a
   * destination that resolves to nothing is the same situation as a contact
   * that does.
   *
   * Returning a reason writes ONE `skipped` receipt and ends the job `ok`.
   * That is the whole point: the alternative available to a channel today is
   * to throw from `render()`, which is called outside the sender's attempt
   * wrapper, so it writes no receipt at all and the job retries a contact
   * that will never resolve, burning every attempt down to a terminal
   * failure.
   *
   * `recipient` comes back with the reason because the receipt's `contact`
   * column is `NOT NULL`, and a channel that cannot resolve a user still
   * knows the string it was handed.
   *
   * ⚠️ **The admin preview does not consult this.**
   * `AdminNotificationController.preview` calls the sender's `render()`
   * directly, with no gate, so previewing a message whose recipient has
   * since disappeared reaches a `render()` that cannot resolve anybody. It
   * throws, and the preview reports `template-missing` where the template is
   * in fact fine. That is deliberate: widening the preview resource's
   * `reason` for a rare row on a deleted account costs a schema change and a
   * UI branch in `@alepha/ui`, for a more precise label on a screen an
   * operator reaches once a quarter.
   *
   * Default undefined, so every existing channel is unaffected.
   */
  public async unavailable(
    _payload: NotificationPayload,
  ): Promise<{ reason: string; recipient: string } | undefined> {
    return undefined;
  }

  /**
   * What the delivery receipt records as the provider.
   *
   * Defaults to this channel's own class name. A channel that is a thin
   * adapter over a swappable transport overrides it to name that transport
   * instead: `NotificationEmailChannel` returns its `EmailProvider`'s class
   * name, so the audit trail keeps saying `BrevoEmailProvider` rather than
   * the channel that wrapped it.
   */
  public providerName(): string {
    return this.constructor.name;
  }

  /**
   * The contact this message is addressed to.
   *
   * For an addressable channel only: `contact` is optional on the payload
   * because a sink has none, and a channel that needs one would otherwise
   * have to widen `recipient` to `string | undefined` and push the problem
   * into the receipt's NOT NULL column.
   *
   * The sender refuses an addressable send with no contact before it ever
   * gets here, so reaching this throw means a payload built by hand.
   */
  protected requireContact(payload: NotificationPayload): string {
    const contact = payload.contact;
    if (!contact) {
      throw new AlephaError(
        `Notification "${payload.template}" has no contact, which channel "${this.channel}" needs.`,
      );
    }
    return contact;
  }
}
