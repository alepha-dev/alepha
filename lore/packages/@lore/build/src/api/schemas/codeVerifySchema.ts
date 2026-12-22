import { z } from "alepha";

import { codeCommitStatusStateSchema } from "./codeCommitStatusStateSchema.ts";

/**
 * What Lore's built-in check said of a commit, and its run.
 */
export const codeVerifySchema = z.object({
  state: codeCommitStatusStateSchema,
  targetUrl: z.text({ maxLength: 2048 }).optional(),
});
