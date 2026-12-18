import { z } from "alepha";

import { cartLineSchema } from "./cartLineSchema.ts";

export const pricedCartSchema = z.object({
  cartId: z.uuid(),
  lines: z.array(cartLineSchema),
  itemsTotal: z.integer(),
  discountTotal: z.integer(),
  discountLabel: z.text().optional(),
  promotionCode: z.text().optional(),
  /**
   * The applied code does not apply any more, and why.
   */
  promotionRefused: z.text().optional(),
  subtotal: z.integer(),
  currency: z.text(),
});
