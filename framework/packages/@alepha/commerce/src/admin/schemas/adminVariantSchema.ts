import { type Infer, z } from "alepha";

import { productVariants } from "../../entities/productVariants.ts";

/**
 * A variant with its live stock figures.
 */
export const adminVariantSchema = productVariants.schema.extend({
  onHand: z.integer(),
  reserved: z.integer(),
  available: z.integer(),
});

export type AdminVariantResource = Infer<typeof adminVariantSchema>;
