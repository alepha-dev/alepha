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
  /**
   * The commit index has not reached all of them yet: `commits` is empty and
   * nothing is claimed about the tag, to ask again in a moment.
   */
  indexing: z.boolean(),
});

export type CodeTagCommits = Infer<typeof codeTagCommitsSchema>;
