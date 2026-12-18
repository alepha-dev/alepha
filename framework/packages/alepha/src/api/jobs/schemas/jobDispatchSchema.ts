import { type Infer, z } from "alepha";

/**
 * Name of the queue `$job` dispatches through.
 *
 * Kept stable, it is the backend key, so changing it strands any message
 * still in flight across a deploy.
 */
export const JOB_DISPATCH_QUEUE = "api:jobs:dispatch";

/**
 * Wire format of a dispatch message.
 */
export const jobDispatchSchema = z.object({
  jobName: z.text(),
  executionId: z.text(),
});

export type JobDispatchMessage = Infer<typeof jobDispatchSchema>;
