import { z } from "alepha";

export const cartLineSchema = z.object({
  lineId: z.uuid(),
  productId: z.uuid(),
  variantId: z.uuid().optional(),
  lineConfig: z.record(z.text(), z.any()).optional(),
  name: z.text(),
  variantLabel: z.text().optional(),
  kind: z.text(),
  unitPrice: z.integer(),
  quantity: z.integer(),
  discount: z.integer(),
  lineTotal: z.integer(),
  image: z.text().optional(),
});
