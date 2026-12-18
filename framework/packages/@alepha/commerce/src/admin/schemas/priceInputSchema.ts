import { z } from "alepha";

export const priceInputSchema = z.object({
  currency: z.text({ minLength: 3, maxLength: 3 }),
  price: z.integer().min(0),
  variantId: z.uuid().optional(),
});
