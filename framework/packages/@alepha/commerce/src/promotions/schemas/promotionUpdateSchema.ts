import { z } from "alepha";

import { promotionInputSchema } from "./promotionInputSchema.ts";

/**
 * `null` clears what an update would otherwise leave alone: a code comes off
 * (the promotion turns automatic), a limit or an end of the window goes.
 */
export const promotionUpdateSchema = promotionInputSchema.partial().extend({
  code: z.text({ minLength: 1, maxLength: 64 }).nullable().optional(),
  minSubtotal: z.integer().min(0).nullable().optional(),
  currency: z.text({ minLength: 3, maxLength: 3 }).nullable().optional(),
  startsAt: z.text().nullable().optional(),
  endsAt: z.text().nullable().optional(),
  usageLimit: z.integer().min(1).nullable().optional(),
  usagePerCustomer: z.integer().min(1).nullable().optional(),
});
