import { type Infer, z } from "alepha";

/**
 * Where a pushed Quest Flow branch (`q/<id>`, `e/<n>`) is on its way to the
 * default branch (#Q5792), as the job view's Commit and branch card reads
 * it:
 * - `waiting`: its quest (or epic) is landing, and no landing run has it
 *   stacked yet;
 * - `verifying`: a landing run that started after it entered landing runs,
 *   with it stacked on `lore/land` while Verify runs;
 * - `failed`: the landing run left it out (its quest tagged needs-answer,
 *   a red Verify or a conflict), `jobId` that run;
 * - `landed`: its quest (or epic) completed, its commits on the default
 *   branch;
 * - `unknown`: not a Quest Flow branch, or nothing lands it.
 */
export const questFlowBranchStateSchema = z.object({
  branch: z.string(),
  state: z.enum(["waiting", "verifying", "failed", "landed", "unknown"]),
  /**
   * The landing run that verifies it now, or the one that left it out.
   */
  jobId: z.uuid().optional(),
});

export type QuestFlowBranchState = Infer<typeof questFlowBranchStateSchema>;
