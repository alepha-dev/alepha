import { $atom, type Infer, runtimeRuleSchema, z } from "alepha";

/**
 * Browser React runtime rules (`alepha.react.rules.options`): flags client-side
 * `$action` fetch storms and browser rendering/interaction regressions.
 */
export const reactRulesOptions = $atom({
  name: "alepha.react.rules.options",
  schema: z.object({
    "ui.repeated-action": runtimeRuleSchema
      .extend({
        windowMs: z
          .integer()
          .min(1)
          .describe(
            "Rolling window duration in ms for counting invocations of the same `$action` route template on the active React route.",
          ),
      })
      .describe(
        "Maximum client-side invocations of the same `$action` route template (`<METHOD /api/path>`) within `windowMs` on the active React route pattern before flagging an N+1 or refetch storm.",
      ),
    "ui.slow-interaction": runtimeRuleSchema.describe(
      "Maximum Interaction to Next Paint (INP) duration in ms on the active React route pattern before flagging a slow UI interaction.",
    ),
    "ui.layout-shift": runtimeRuleSchema.describe(
      "Maximum Cumulative Layout Shift (CLS) score on the active React route pattern before flagging unstable layout: the largest burst of shifts of one visit (less than 1 s apart, 5 s at most), not every shift since the page was opened.",
    ),
    "ui.hydration-mismatch": runtimeRuleSchema.describe(
      "Maximum tolerated React SSR hydration mismatches on the active React route pattern (default 0 flags any occurrence).",
    ),
  }),
  default: {
    "ui.repeated-action": {
      enabled: true,
      limit: 6,
      windowMs: 2000,
    },
    "ui.slow-interaction": {
      enabled: true,
      limit: 500,
    },
    "ui.layout-shift": {
      enabled: true,
      limit: 0.25,
    },
    "ui.hydration-mismatch": {
      enabled: true,
      limit: 0,
    },
  },
});

export type ReactRulesOptions = Infer<typeof reactRulesOptions.schema>;

declare module "alepha" {
  interface State {
    [reactRulesOptions.key]: ReactRulesOptions;
  }

  interface RuntimeRules {
    "ui.repeated-action": true;
    "ui.slow-interaction": true;
    "ui.layout-shift": true;
    "ui.hydration-mismatch": true;
  }
}
