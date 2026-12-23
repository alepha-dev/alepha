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
   * The last 7 days when absent.
   */
  range: z.enum(["today", "7d", "30d", "90d"]).optional(),
  /**
   * The metric drawn, the first of the dataset when absent.
   */
  metric: z.string().max(255).optional(),
  /**
   * What Explore reads, the first dataset when absent.
   */
  dataset: z.string().max(255).optional(),
  /**
   * The dimension Explore splits by, the first of the dataset when absent.
   */
  by: z.string().max(255).optional(),
});
