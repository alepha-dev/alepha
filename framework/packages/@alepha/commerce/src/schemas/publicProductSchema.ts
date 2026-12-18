import { type Infer, z } from "alepha";

import { optionGroupSchema } from "./optionGroupSchema.ts";
import { publicVariantSchema } from "./publicVariantSchema.ts";

/**
 * A product as a storefront needs it.
 *
 * Spelled out rather than `products.schema.extend({ available })`: the entity
 * schema is the wrong contract for a public endpoint, it would ship the row
 * version to anyone who asked. (The admin controller does extend it, for an
 * audience that may see that.)
 *
 * `available` and not `onHand`: what is in the drawer is nobody's business, and
 * quoting it would promise units already in someone else's checkout.
 */
export const publicProductSchema = z.object({
  id: z.uuid(),
  kind: z.text(),
  slug: z.text(),
  name: z.text(),
  description: z.text().optional(),
  price: z.integer(),
  currency: z.text(),
  /**
   * Struck through beside the price: only ever higher than it, and only in the
   * product's own currency.
   */
  compareAtPrice: z.integer().optional(),
  metaTitle: z.text().optional(),
  metaDescription: z.text().optional(),
  weightGrams: z.integer().optional(),
  lengthMm: z.integer().optional(),
  widthMm: z.integer().optional(),
  heightMm: z.integer().optional(),
  images: z.array(z.text()),
  attributes: z.record(z.text(), z.any()).optional(),
  available: z.integer(),
  optionGroups: z.array(optionGroupSchema),
  /**
   * The lowest price on sale, on a product whose variants differ: what a
   * listing says after "from".
   */
  priceFrom: z.integer().optional(),
  /**
   * On the detail only: a listing draws no picker.
   */
  variants: z.array(publicVariantSchema).optional(),
});

export type PublicProduct = Infer<typeof publicProductSchema>;
