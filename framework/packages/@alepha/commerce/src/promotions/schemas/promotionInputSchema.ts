import { z } from "alepha";

import { promotionKindEnum } from "../entities/promotions.ts";

export const promotionInputSchema = z.object({
  name: z.text({ minLength: 1, maxLength: 120 }),
  code: z.text({ minLength: 1, maxLength: 64 }).optional(),
  kind: promotionKindEnum,
  value: z.integer().min(0).optional(),
  minSubtotal: z.integer().min(0).optional(),
  currency: z.text({ minLength: 3, maxLength: 3 }).optional(),
  startsAt: z.text().optional(),
  endsAt: z.text().optional(),
  usageLimit: z.integer().min(1).optional(),
  usagePerCustomer: z.integer().min(1).optional(),
  active: z.boolean().optional(),
});
