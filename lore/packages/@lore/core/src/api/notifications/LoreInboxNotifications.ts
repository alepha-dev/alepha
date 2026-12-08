/**
 * The language Lore's notifications are sent in.
 *
 * Its message templates are gone (#Q4802): a mention, a use case's
 * validation request and a feedback item's triage or answer used to push
 * straight to an address. Every notification now goes through a project
 * event and the subscriptions to it (`ProjectEventNotifications`), system
 * messages aside (`InvitationNotifications`, the framework's auth mails).
 */
export class LoreInboxNotifications {
  /**
   * The language every Lore notification is sent in.
   *
   * ⚠️ **Explicit, and one constant rather than a literal per call site.**
   * `$notification` resolves the language from the CURRENT REQUEST, which
   * belongs to whoever triggered the message: a French author pinging an
   * English colleague would mail them French, unpredictably, per message.
   * `pushMany` has no fallback at all - its per-contact `lang` is documented
   * as explicit only.
   *
   * And there is nothing better to read: `users` carries no `language`
   * column, and Lore's language lives in a cookie in the reader's browser.
   * Adding that column is a real feature with a settings surface and a
   * backfill, and this is the one place that changes the day it lands.
   */
  public readonly lang = "en";
}
