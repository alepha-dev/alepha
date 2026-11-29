import { type Infer, z } from "alepha";

/**
 * The period of the admin AI usage report: one calendar month, in UTC.
 */
export const aiUsageQuerySchema = z.object({
  /**
   * `YYYY-MM`. Unset reads the current month.
   */
  month: z
    .text({ maxLength: 7 })
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
    .optional(),
});

export type AiUsageQuery = Infer<typeof aiUsageQuerySchema>;
