import { $atom, type Infer, runtimeRuleSchema, z } from "alepha";

/**
 * Cache runtime rules (`alepha.cache.rules.options`): flags `$cache`
 * containers whose hit rate drops below `limit` (%) once `minSamples`
 * lookups have accumulated in the rolling window.
 */
export const cacheRulesOptions = $atom({
  name: "alepha.cache.rules.options",
  schema: z.object({
    "cache.low-hit-rate": runtimeRuleSchema
      .extend({
        minSamples: z
          .integer()
          .min(1)
          .describe(
            "Minimum lookups in the rolling window before judging a cache's hit rate.",
          ),
        windowMs: z
          .integer()
          .min(1)
          .describe(
            "Rolling window duration in milliseconds (measured with performance.now()).",
          ),
      })
      .describe(
        "Minimum hit rate percentage (0-100) a `$cache` container must maintain after `minSamples` lookups. `cache:staleServed` counts as a hit.",
      ),
  }),
  default: {
    "cache.low-hit-rate": {
      enabled: true,
      limit: 10,
      minSamples: 100,
      windowMs: 10 * 60_000,
    },
  },
  serverOnly: true,
});

export type CacheRulesOptions = Infer<typeof cacheRulesOptions.schema>;

declare module "alepha" {
  interface State {
    [cacheRulesOptions.key]: CacheRulesOptions;
  }

  interface RuntimeRules {
    "cache.low-hit-rate": true;
  }
}
