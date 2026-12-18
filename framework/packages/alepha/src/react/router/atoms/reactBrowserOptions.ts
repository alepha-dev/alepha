import { $atom, type Infer, z } from "alepha";

/**
 * React browser renderer configuration atom
 */
export const reactBrowserOptions = $atom({
  name: "alepha.react.browser.options",
  schema: z.object({
    /**
     * What the router does with scroll position after a navigation.
     *
     * - `auto` (default): what a browser does. A new navigation goes to the
     *   top, or to the `#hash` target when the URL has one; back and forward
     *   restore the position that entry was left at.
     * - `top`: always jump to the top, including on back/forward. This was the
     *   only behaviour before, and it is why Back appeared to "scroll up".
     * - `manual`: the router never touches scroll.
     */
    scrollRestoration: z.enum(["auto", "top", "manual"]),
    /**
     * Intercept clicks on plain `<a href="/...">` anchors and route them
     * through the SPA router, so authors don't need `<Link>` everywhere
     * (notably for SSR/Markdown HTML rendered as raw markup).
     *
     * Skips: modifier keys, non-primary mouse buttons, `target` other than
     * `_self`, `download`, `data-no-router`, non-http(s) schemes, hash-only
     * hrefs, external origins, and clicks already `defaultPrevented`.
     */
    interceptAnchorClicks: z.boolean().default(true),
  }),
  default: {
    scrollRestoration: "auto" as const,
    interceptAnchorClicks: true,
  },
});

export type ReactBrowserRendererOptions = Infer<
  typeof reactBrowserOptions.schema
>;

declare module "alepha" {
  interface State {
    [reactBrowserOptions.key]: ReactBrowserRendererOptions;
  }
}
