import { z } from "alepha";

/**
 * What the analytics page keeps in its URL. The filters are not in it: a
 * value filtered on may name a person.
 */
export const analyticsPageQuerySchema = z.object({
  /**
   * The dataset shown, or `explore`. The overview when absent.
   */
  view: z.string().max(255).optional(),
  /**
   * Today when it says so, the last 7 days when absent.
   */
  range: z.enum(["today", "7d", "30d", "90d"]).optional(),
  /**
   * The metric drawn on a dataset's page, its first when absent.
   */
  metric: z.string().max(255).optional(),
});
