import { z } from "alepha";

/**
 * What the Variables tab keeps in its address: the open variable's name.
 */
export const stackVariablesQuerySchema = z.object({
  variable: z.string().optional(),
});
