import { type Infer, z } from "alepha";

import { codeAuthorSchema } from "./codeAuthorSchema.ts";
import { codeBotSchema } from "./codeBotSchema.ts";
import { codeCommitSummarySchema } from "./codeCommitSummarySchema.ts";
import { codeQuestRefSchema } from "./codeQuestRefSchema.ts";
import { codeVerifySchema } from "./codeVerifySchema.ts";

/**
 * One row of a history (#Q4136): the commit, its quests, and who its author
 * is: the member the email matches, or the bot (#E257).
 */
export const codeLogEntrySchema = codeCommitSummarySchema.extend({
  quests: z.array(codeQuestRefSchema),
  member: codeAuthorSchema.optional(),
  bot: codeBotSchema.optional(),
  /**
   * Absent when nothing checked this very commit.
   */
  verify: codeVerifySchema.optional(),
});

export type CodeLogEntry = Infer<typeof codeLogEntrySchema>;
