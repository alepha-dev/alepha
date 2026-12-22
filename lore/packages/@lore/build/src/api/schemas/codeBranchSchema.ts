import { type Infer, z } from "alepha";

import { codeBotSchema } from "./codeBotSchema.ts";
import { codeCommitSummarySchema } from "./codeCommitSummarySchema.ts";
import { codeQuestRefSchema } from "./codeQuestRefSchema.ts";
import { codeVerifySchema } from "./codeVerifySchema.ts";

/**
 * A branch as the Branches page lists it (#Q4137): its last commit, and how
 * far it is ahead of and behind the default branch, counted on the commit
 * index and capped at 100 (`aheadCapped` reads "100+").
 */
export const codeBranchSchema = z.object({
  name: z.text({ maxLength: 255 }),
  sha: z.text({ minLength: 40, maxLength: 40 }),
  isDefault: z.boolean(),
  commit: codeCommitSummarySchema.optional(),
  ahead: z.integer(),
  behind: z.integer(),
  aheadCapped: z.boolean(),
  behindCapped: z.boolean(),
  /**
   * The index lacks this branch or the default one: the counts are not
   * known yet.
   */
  indexing: z.boolean(),
  /**
   * What the branch is for (#E257), as Plan answers it: its quest, its epic,
   * or the quests of a run.
   */
  owner: z
    .object({
      kind: z.enum(["quest", "epic", "run"]),
      number: z.integer().optional(),
      title: z.string(),
      status: z.text({ maxLength: 40 }),
      done: z.boolean(),
      progress: z.object({ done: z.integer(), total: z.integer() }).optional(),
    })
    .optional(),
  /**
   * The quests of the commits it is ahead by.
   */
  quests: z.array(codeQuestRefSchema),
  /**
   * The agent job at work on it now.
   */
  job: z
    .object({
      jobId: z.uuid(),
      status: z.enum(["queued", "running"]),
      bot: codeBotSchema.optional(),
    })
    .optional(),
  verify: codeVerifySchema.optional(),
  /**
   * Everything it holds is on the default branch, as it is or stacked under
   * another sha, and nothing is left to do on it: it can go.
   */
  landed: z.boolean(),
});

export type CodeBranch = Infer<typeof codeBranchSchema>;
