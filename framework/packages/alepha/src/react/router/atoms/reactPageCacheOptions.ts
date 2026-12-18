import { $atom, type Infer, z } from "alepha";

/**
 * Page cache configuration atom.
 */
export const reactPageCacheOptions = $atom({
  name: "alepha.react.page.cache",
  schema: z.object({
    enabled: z
      .boolean()
      .describe("Whether shareable pages are cached automatically."),
    max: z
      .number()
      .describe(
        "Most entries the in-process tier keeps before evicting the least recently used.",
      ),
    anonymousCheck: z
      .boolean()
      .describe(
        "Outside production, render a page again as an anonymous visitor before its first cache write, and refuse the write when the two differ.",
      ),
  }),
  default: {
    enabled: true,
    max: 1000,
    anonymousCheck: true,
  },
  serverOnly: true,
});

export type ReactPageCacheOptions = Infer<typeof reactPageCacheOptions.schema>;

declare module "alepha" {
  interface State {
    [reactPageCacheOptions.key]: ReactPageCacheOptions;
  }
}
