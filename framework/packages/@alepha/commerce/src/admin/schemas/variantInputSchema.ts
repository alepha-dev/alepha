import { z } from "alepha";

export const variantInputSchema = z.object({
  sku: z.text({ minLength: 1, maxLength: 64 }),
  options: z.record(z.text(), z.text()),
  price: z.integer().min(0).optional(),
  compareAtPrice: z.integer().min(0).optional(),
  image: z.text({ maxLength: 500 }).optional(),
  weightGrams: z.integer().min(0).optional(),
  position: z.integer().optional(),
  active: z.boolean().optional(),
});
