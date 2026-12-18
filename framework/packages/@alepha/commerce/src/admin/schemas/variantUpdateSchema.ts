import { z } from "alepha";

import { variantInputSchema } from "./variantInputSchema.ts";

/**
 * `null` clears what an update would otherwise leave alone: the variant falls
 * back to its product's price, compare-at price and weight.
 */
export const variantUpdateSchema = variantInputSchema.partial().extend({
  price: z.integer().min(0).nullable().optional(),
  compareAtPrice: z.integer().min(0).nullable().optional(),
  image: z.text({ maxLength: 500 }).nullable().optional(),
  weightGrams: z.integer().min(0).nullable().optional(),
});
