import { type Infer, z } from "alepha";

/**
 * How a member is told of an event they subscribed to: in Lore's inbox, by
 * email, by a push on their phones that run the Lore app, or any of them.
 */
export const subscriptionChannelSchema = z
  .enum(["inapp", "email", "push"])
  .meta({ mode: "text" });

export type SubscriptionChannel = Infer<typeof subscriptionChannelSchema>;
