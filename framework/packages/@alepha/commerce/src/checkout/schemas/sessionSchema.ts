import { z } from "alepha";

export const sessionSchema = z.object({
  id: z.uuid(),
  status: z.text(),
  subtotal: z.integer(),
  discountTotal: z.integer(),
  shippingTotal: z.integer(),
  taxTotal: z.integer(),
  grandTotal: z.integer(),
  currency: z.text(),
  orderId: z.uuid().optional(),
  vatNumber: z.text().optional(),
});
