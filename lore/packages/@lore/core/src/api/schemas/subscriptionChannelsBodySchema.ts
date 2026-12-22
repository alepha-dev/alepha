import { type Infer, z } from "alepha";

import { subscriptionChannelSchema } from "./subscriptionChannelSchema.ts";

/**
 * How a member's subscription tells them, changed on the row itself
 * (#Q6133).
 */
export const subscriptionChannelsBodySchema = z.object({
  channels: z.array(subscriptionChannelSchema).min(1).max(3),
});

export type SubscriptionChannelsBody = Infer<
  typeof subscriptionChannelsBodySchema
>;
