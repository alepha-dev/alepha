/**
 * An unread indicator shown on the browser tab: a `(N) ` prefix on the
 * document title and a badge drawn over the favicon.
 *
 * Applied by `BrowserHeadProvider` when it writes the head to the DOM, so it
 * survives navigations, `afterPages` hooks and `useHead().setHead({ title })`,
 * and never reaches the server-rendered HTML or `og:title`.
 */
export interface TabBadgeOptions {
  /**
   * The unread count. Nothing is shown when it is `0` or `undefined`.
   */
  count?: number;

  /**
   * `false` registers nothing: a caller that opts out never shadows another
   * owner's badge.
   *
   * @default true
   */
  enabled?: boolean;

  /**
   * What the favicon shows while the count is positive: a `"dot"` (crisp at
   * 16 px, the title already carries the number), the `"count"` itself, or
   * nothing (`"none"`, the title prefix alone).
   *
   * @default "dot"
   */
  faviconMode?: "dot" | "count" | "none";

  /**
   * The badge's fill colour, a CSS colour.
   *
   * @default "#e5484d"
   */
  color?: string;

  /**
   * Builds the badged title from the page's own title and the count.
   *
   * @default (title, count) => `(${count > 99 ? "99+" : count}) ${title}`
   */
  formatTitle?: (title: string, count: number) => string;
}
