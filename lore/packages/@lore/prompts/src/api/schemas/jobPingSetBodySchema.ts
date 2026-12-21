import { subscriptionChannelSchema } from "@lore/core/schemas";
import { type Infer, z } from "alepha";

/**
 * Where a member is told of one job's end (#Q5897). Nothing picked removes
 * the ping.
 */
export const jobPingSetBodySchema = z.object({
  channels: z.array(subscriptionChannelSchema).max(2),
  projectChannelIds: z.array(z.string().max(64)).max(20).optional(),
});

export type JobPingSetBody = Infer<typeof jobPingSetBodySchema>;
