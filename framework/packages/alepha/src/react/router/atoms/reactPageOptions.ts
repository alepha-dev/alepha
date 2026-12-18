import { $atom, z } from "alepha";

export const reactPageOptions = $atom({
  name: "alepha.react.page.options",
  description: "Configuration options for the React page provider.",
  schema: z.object({
    /**
     * Enable React StrictMode wrapper.
     */
    strictMode: z.boolean().default(true),
    /**
     * RegExp pattern (as string) to detect file-like URLs (e.g. /hello.txt, /wp-login.php).
     * When a request hits a route that swallows arbitrary paths and matches
     * this pattern, a plain 404 is returned before the route answers at all.
     *
     * Two routes swallow arbitrary paths: the catch-all `/*`, and a
     * **root-level param** such as `/:slug`, which matches every unclaimed
     * root segment. The second matters as much as the first: an orphaned build
     * asset (`/chunk.OLD.js`, which every deploy creates) lands on it, and if
     * that page is guarded the probe is answered as an authorization question
     * rather than as the 404 it is.
     *
     * Set to empty string to disable this behavior.
     *
     * @default "\\.[a-zA-Z0-9]{1,10}$"
     */
    staticFilePattern: z.string(),
    /**
     * How long a navigation may run, in milliseconds, before the page's
     * `loading` component replaces it in its slot. A navigation faster than
     * this never shows one.
     *
     * @default 200
     */
    loadingDelay: z.number(),
  }),
  default: {
    strictMode: true,
    staticFilePattern: "\\.[a-zA-Z0-9]{1,10}$",
    loadingDelay: 200,
  },
});
