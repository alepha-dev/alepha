import { z } from "alepha";

import { commentSourceSchema } from "./commentSourceSchema.ts";

/**
 * What a caller may say of how their comment was written: `commentSourceSchema`
 * without `system`, which Lore alone stamps on its own words. Those pass the
 * blocked words and cannot be reported (#Q6165), so nobody else may claim it.
 */
export const claimedCommentSourceSchema = commentSourceSchema.extend({
  kind: z.enum(["mcp", "cli"]),
});
