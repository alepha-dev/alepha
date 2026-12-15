import { type Infer, z } from "alepha";

/**
 * What a quest usage entry's dollars are (#E212): `billed`, money actually
 * charged (an API-key account); `api-equivalent`, what the same tokens
 * would cost at API prices (a subscription, or a client-side estimate);
 * `unknown`, no dollars at all, never shown as $0.
 */
export const questUsageCostKindSchema = z.enum([
  "billed",
  "api-equivalent",
  "unknown",
]);

export type QuestUsageCostKind = Infer<typeof questUsageCostKindSchema>;
