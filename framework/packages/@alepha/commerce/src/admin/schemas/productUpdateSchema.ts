import { z } from "alepha";

import { productInputSchema } from "./productInputSchema.ts";

/**
 * `null` clears what an update would otherwise leave alone: a sale ends by
 * taking the compare-at price off, a product goes back to the seller's default
 * VAT rate, or out of its category.
 */
export const productUpdateSchema = productInputSchema.partial().extend({
  categoryId: z.uuid().nullable().optional(),
  vatRateBps: z.integer().min(0).max(10000).nullable().optional(),
  compareAtPrice: z.integer().min(0).nullable().optional(),
  metaTitle: z.text({ maxLength: 200 }).nullable().optional(),
  metaDescription: z.text({ maxLength: 500 }).nullable().optional(),
  weightGrams: z.integer().min(0).nullable().optional(),
  lengthMm: z.integer().min(0).nullable().optional(),
  widthMm: z.integer().min(0).nullable().optional(),
  heightMm: z.integer().min(0).nullable().optional(),
});
