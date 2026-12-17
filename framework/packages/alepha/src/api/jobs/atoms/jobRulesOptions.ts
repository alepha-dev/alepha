import { $atom, type Infer, runtimeRuleSchema, z } from "alepha";

/**
 * Job runtime rules (`alepha.jobs.rules.options`): flags `$job` retry storms
 * and, on long-lived servers, scheduled cron job overruns.
 */
export const jobRulesOptions = $atom({
  name: "alepha.jobs.rules.options",
  schema: z.object({
    "job.retry-storm": runtimeRuleSchema
      .extend({
        windowMs: z
          .integer()
          .min(1)
          .describe(
            "Rolling window duration in ms for detecting retry bursts across executions of the same job (performance.now()).",
          ),
        windowLimit: z
          .integer()
          .min(1)
          .describe(
            "Maximum retries scheduled for the same job within `windowMs` before flagging a retry storm.",
          ),
      })
      .describe(
        "Flags `$job` executions succeeding only after more than `limit` attempts, scheduling retries once attempts reach `limit`, or exceeding `windowLimit` retries within `windowMs`.",
      ),
    "job.overrun": runtimeRuleSchema.describe(
      "Percentage of a cron `$job`'s schedule interval consumed by one execution (or immediate violation when a tick overlaps an in-flight run). Long-lived servers only, off on serverless and under test.",
    ),
  }),
  default: {
    "job.retry-storm": {
      enabled: true,
      limit: 3,
      windowMs: 5 * 60_000,
      windowLimit: 10,
    },
    "job.overrun": {
      enabled: true,
      limit: 100,
    },
  },
  serverOnly: true,
});

export type JobRulesOptions = Infer<typeof jobRulesOptions.schema>;

declare module "alepha" {
  interface State {
    [jobRulesOptions.key]: JobRulesOptions;
  }

  interface RuntimeRules {
    "job.retry-storm": true;
    "job.overrun": true;
  }
}
