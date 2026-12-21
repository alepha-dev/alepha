import { subscriptionChannelSchema } from "@lore/core/schemas";
import { type Infer, z } from "alepha";

/**
 * A member's own ping on a job (#Q5897).
 */
export const jobPingResourceSchema = z.object({
  /**
   * The job it waits for now: the last attempt of the chain, when the job
   * asked about was continued automatically.
   */
  jobId: z.uuid(),
  channels: z.array(subscriptionChannelSchema),
  projectChannelIds: z.array(z.string()),
});

export type JobPingResource = Infer<typeof jobPingResourceSchema>;
