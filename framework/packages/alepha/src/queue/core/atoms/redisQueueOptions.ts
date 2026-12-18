import { $atom, type Infer, z } from "alepha";

/**
 * Redis queue configuration atom.
 */
export const redisQueueOptions = $atom({
  name: "alepha.queue.redis.options",
  schema: z.object({
    delayScanBatch: z
      .integer()
      .min(1)
      .describe(
        "How many due messages one delay-tier scan promotes into the list. The scan only runs when the list is empty, so this bounds a burst coming due at once without adding a round trip to a busy queue.",
      )
      .default(50),
  }),
  default: {
    delayScanBatch: 50,
  },
  serverOnly: true,
});

export type RedisQueueOptions = Infer<typeof redisQueueOptions.schema>;

declare module "alepha" {
  interface State {
    [redisQueueOptions.key]: RedisQueueOptions;
  }
}
