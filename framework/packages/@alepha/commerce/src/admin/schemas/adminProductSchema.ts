import { type Infer, z } from "alepha";

import { products } from "../../entities/products.ts";

/**
 * A catalog row with its live stock figures, which is what an admin needs.
 */
export const adminProductSchema = products.schema.extend({
  onHand: z.integer(),
  reserved: z.integer(),
  available: z.integer(),
  /**
   * How many variants the product sells through. Above zero, a stock movement
   * has to name one.
   */
  variantCount: z.integer(),
});

export type AdminProductResource = Infer<typeof adminProductSchema>;
