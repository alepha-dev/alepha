import { $atom, type Infer, z } from "alepha";

/**
 * Queue worker configuration atom.
 */
export const queueWorkerOptions = $atom({
  name: "alepha.queue.worker.options",
  schema: z.object({
    interval: z
      .integer()
      .describe(
        "Interval in milliseconds to wait before checking for new messages.",
      )
      .default(1000),
    maxInterval: z
      .integer()
      .describe(
        "Maximum interval in milliseconds to wait before checking for new messages.",
      )
      .default(32000),
    concurrency: z
      .integer()
      .describe(
        "Number of workers to run concurrently. Useful only if you are doing a lot of I/O.",
      )
      .default(1),
    drainTimeout: z
      .integer()
      .describe(
        "Milliseconds in-flight messages have, from the moment stop begins, before their signal aborts. Default 5000. It has to fit in the 8 s `stop()` gives every hook: a longer value is shortened to what fits, with a warning at start.",
      )
      .optional(),
  }),
  default: {
    interval: 1000,
    maxInterval: 32000,
    concurrency: 1,
    drainTimeout: 5_000,
  },
  serverOnly: true,
});

export type QueueWorkerOptions = Infer<typeof queueWorkerOptions.schema>;

declare module "alepha" {
  interface State {
    [queueWorkerOptions.key]: QueueWorkerOptions;
  }
}
