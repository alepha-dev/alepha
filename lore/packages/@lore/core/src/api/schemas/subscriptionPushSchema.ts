import { type Infer, z } from "alepha";

/**
 * Whether the caller asked to be told of anything on their phone.
 */
export const subscriptionPushSchema = z.object({
  wanted: z.boolean(),
});

export type SubscriptionPush = Infer<typeof subscriptionPushSchema>;
