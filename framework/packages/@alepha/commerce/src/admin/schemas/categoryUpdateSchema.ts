import { z } from "alepha";

import { categoryInputSchema } from "./categoryInputSchema.ts";

/**
 * `null` clears what an update would otherwise leave alone: a category goes
 * back to the top level.
 */
export const categoryUpdateSchema = categoryInputSchema.partial().extend({
  parentId: z.uuid().nullable().optional(),
  description: z.text({ maxLength: 4000 }).nullable().optional(),
});
