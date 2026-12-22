import { signedBotSchema } from "@lore/core/schemas";
import { type Infer } from "alepha";

import { epicReviewItems } from "../entities/epicReviewItems.ts";

/**
 * One review item as the API answers it: the row (#E121), its bots
 * resolved for the reader (#E251).
 */
export const epicReviewItemResourceSchema = epicReviewItems.schema
  .omit({ answeredByBot: true, createdByBot: true })
  .extend({
    answeredByBot: signedBotSchema.optional(),
    createdByBot: signedBotSchema.optional(),
  });

export type EpicReviewItemResource = Infer<typeof epicReviewItemResourceSchema>;
