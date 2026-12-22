import { type Infer, z } from "alepha";

import { codeBotSchema } from "./codeBotSchema.ts";
import { codeCommitSummarySchema } from "./codeCommitSummarySchema.ts";
import { codeDeploymentSchema } from "./codeDeploymentSchema.ts";
import { codeVerifySchema } from "./codeVerifySchema.ts";

/**
 * What surrounds a commit (#E257), read beside its diff: the quests it
 * serves, the bot session that wrote it, where it is, and the commits before
 * and after it on the default branch.
 */
export const codeCommitContextSchema = z.object({
  quests: z.array(
    z.object({
      number: z.integer(),
      title: z.text({ maxLength: 500 }),
      status: z.text({ maxLength: 40 }),
      objectives: z.array(
        z.object({
          title: z.string(),
          state: z.enum(["open", "done", "waived"]),
        }),
      ),
    }),
  ),
  bot: codeBotSchema.optional(),
  session: z
    .object({
      jobId: z.uuid(),
      status: z.text({ maxLength: 40 }),
      turns: z.integer().optional(),
      startedAt: z.string().optional(),
      endedAt: z.string().optional(),
    })
    .optional(),
  verify: codeVerifySchema.optional(),
  /**
   * The copies whose deployed commit holds this one.
   */
  live: z.array(codeDeploymentSchema),
  /**
   * The first tag that holds it, or the release its quest ships in while
   * none does.
   */
  release: z
    .object({
      name: z.text({ maxLength: 255 }),
      tagged: z.boolean(),
    })
    .optional(),
  newer: codeCommitSummarySchema.optional(),
  older: codeCommitSummarySchema.optional(),
  sameQuest: z.array(codeCommitSummarySchema),
});

export type CodeCommitContext = Infer<typeof codeCommitContextSchema>;
