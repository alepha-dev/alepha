import { z } from "alepha";

import { optionGroupSchema } from "../../schemas/optionGroupSchema.ts";

export const productInputSchema = z.object({
  kind: z.text({ maxLength: 64 }).optional(),
  slug: z.text({ minLength: 1, maxLength: 200 }),
  name: z.text({ minLength: 1, maxLength: 200 }),
  description: z.text({ maxLength: 4000 }).optional(),
  categoryId: z.uuid().optional(),
  price: z.integer().min(0),
  currency: z.text({ minLength: 3, maxLength: 3 }).optional(),
  compareAtPrice: z.integer().min(0).optional(),
  metaTitle: z.text({ maxLength: 200 }).optional(),
  metaDescription: z.text({ maxLength: 500 }).optional(),
  weightGrams: z.integer().min(0).optional(),
  lengthMm: z.integer().min(0).optional(),
  widthMm: z.integer().min(0).optional(),
  heightMm: z.integer().min(0).optional(),
  /*
   * VAT rate in basis points.
   *
   * It was missing here while `products.vatRateBps` and
   * `CatalogService.CreateProduct` both had it, so the column the entity
   * documents as the whole reason a mixed-rate catalogue works could not be set
   * through the API at all - an undeclared body field is stripped before the
   * handler sees it. Every product billed at the seller's default rate, and the
   * per-rate breakdown invoicing promises could never have more than one line.
   */
  vatRateBps: z.integer().min(0).max(10000).optional(),
  optionGroups: z.array(optionGroupSchema).optional(),
  images: z.array(z.text({ maxLength: 500 })).optional(),
  config: z.record(z.text(), z.any()).optional(),
  attributes: z.record(z.text(), z.any()).optional(),
  published: z.boolean().optional(),
});
