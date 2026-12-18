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
        "Milliseconds stop waits for in-flight messages before aborting their signal. Default 30000.",
      )
      .optional(),
  }),
  default: {
    interval: 1000,
    maxInterval: 32000,
    concurrency: 1,
    drainTimeout: 30_000,
  },
  serverOnly: true,
});

export type QueueWorkerOptions = Infer<typeof queueWorkerOptions.schema>;

declare module "alepha" {
  interface State {
    [queueWorkerOptions.key]: QueueWorkerOptions;
  }
}
