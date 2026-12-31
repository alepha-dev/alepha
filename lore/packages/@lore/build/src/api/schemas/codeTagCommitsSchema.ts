import { type Infer, z } from "alepha";

import { codeLogEntrySchema } from "./codeLogEntrySchema.ts";

/**
 * What one tag brought since the tag before it, newest first and capped at
 * 100 (#Q6707).
 */
export const codeTagCommitsSchema = z.object({
  tag: z.text({ maxLength: 255 }),
  commits: z.array(codeLogEntrySchema),
  /**
   * Absent on the first tag, which brought the whole history.
   */
  count: z.integer().optional(),
  countCapped: z.boolean(),
});

export type CodeTagCommits = Infer<typeof codeTagCommitsSchema>;
