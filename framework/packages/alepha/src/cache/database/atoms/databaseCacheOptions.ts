import { $atom, type Infer, z } from "alepha";

/**
 * Configuration atom for `DatabaseCacheProvider`.
 */
export const databaseCacheOptions = $atom({
  name: "alepha.cache.database.options",
  schema: z.object({
    sweepProbability: z
      .number()
      .min(0)
      .max(1)
      .describe(
        "Probability (0..1) that a write operation triggers a sweep of expired rows. Set to 0 to disable opportunistic sweeping.",
      )
      .default(0.01),
    sweepBatchSize: z
      .integer()
      .min(1)
      .describe(
        "Maximum number of expired rows deleted per opportunistic sweep.",
      )
      .default(100),
  }),
  default: {
    sweepProbability: 0.01,
    sweepBatchSize: 100,
  },
  serverOnly: true,
});

export type DatabaseCacheOptions = Infer<typeof databaseCacheOptions.schema>;

declare module "alepha" {
  interface State {
    [databaseCacheOptions.key]: DatabaseCacheOptions;
  }
}
