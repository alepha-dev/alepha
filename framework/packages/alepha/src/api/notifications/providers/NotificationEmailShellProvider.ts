/**
 * The seam through which an app wraps every fragment-based notification email
 * body in its own branded HTML layout.
 *
 * Built-in templates (sign-in codes, password resets, API key expiry alerts)
 * and simple app templates emit an HTML fragment rather than a full document.
 * Substituting this provider lets an application wrap all of them in a single
 * layout - with its logo, typography, dark-mode styles, RTL direction, and
 * unsubscribe footer - without duplicating or forking those templates.
 *
 * Templates that already emit a full HTML document (starting with `<!DOCTYPE`
 * or `<html`, such as templates rendered with `alepha/react/email`) bypass
 * {@link wrap} automatically so they are never double-wrapped. Plain-text
 * fallback derivation also runs on the inner fragment before {@link wrap} is
 * called, keeping shell chrome and hidden preview filler out of the text part.
 *
 * The default implementation returns `input.html` unchanged, so an app that
 * does not configure a shell sees no change in behavior.
 *
 * @example
 * ```typescript
 * class AppEmailShell extends NotificationEmailShellProvider {
 *   public override async wrap(input: NotificationEmailShellInput) {
 *     return `<!DOCTYPE html><html lang="${input.lang ?? "en"}"><body>${input.html}</body></html>`;
 *   }
 * }
 * ```
 *
 * Substitute it before modules that import `AlephaApiNotifications`:
 *
 * ```typescript
 * alepha.with({
 *   provide: NotificationEmailShellProvider,
 *   use: AppEmailShell,
 * });
 * ```
 */
export class NotificationEmailShellProvider {
  /**
   * Wrap a rendered HTML fragment in the application's email document shell.
   *
   * Called at render time (both during delivery and in admin previews), inside
   * a job with no request context, so anything it needs must come from `input`
   * or injected services rather than from the current request.
   *
   * Returning `input.html` unchanged opts a specific template or category out
   * of wrapping.
   */
  public wrap(input: NotificationEmailShellInput): string | Promise<string> {
    return input.html;
  }
}

/**
 * The rendered fragment and metadata handed to
 * {@link NotificationEmailShellProvider.wrap}.
 */
export interface NotificationEmailShellInput {
  /**
   * The template's rendered HTML fragment. Full HTML documents bypass the
   * shell and never reach `wrap()`.
   */
  html: string;
  /**
   * The rendered email subject line.
   */
  subject: string;
  /**
   * The `$notification` template's name.
   */
  template: string;
  /**
   * The template's category, when it declares one.
   */
  category?: string;
  /**
   * Whether the template is marked `critical`. Critical emails carry no
   * `unsubscribeUrl`.
   */
  critical: boolean;
  /**
   * The resolved language tag for this notification, when set.
   */
  lang?: string;
  /**
   * One-click unsubscribe URL for this message, when available. Omitted on
   * `critical` templates or when `PUBLIC_URL` is unset.
   */
  unsubscribeUrl?: string;
}
