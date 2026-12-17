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
  }),
  default: {
    "ui.repeated-action": {
      enabled: true,
      limit: 6,
      windowMs: 2000,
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
  }
}
