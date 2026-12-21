/**
 * Canonical Quest Flow branch target parsed from a Git branch name (#E241, #Q5713):
 * - `q/<id>` → Loose Quest `#Q<id>`
 * - `e/<n>` → Epic `#E<n>`
 * - `b/<job>` → one run's branch, holding several quests (#Q5816): the
 *   first 8 characters of the job's id
 */
export type QuestFlowBranchTarget =
  | { kind: "quest"; number: number; branch: string }
  | { kind: "epic"; number: number; branch: string }
  | { kind: "batch"; job: string; branch: string };

const QUEST_BRANCH = /^q\/([1-9]\d{0,8})$/;
const EPIC_BRANCH = /^e\/([1-9]\d{0,8})$/;
const BATCH_BRANCH = /^b\/([0-9a-f]{8})$/;

/**
 * Parse a Quest Flow branch name (`q/<id>`, `e/<n>` or `b/<job>`, with or without
 * `refs/heads/` prefix), or `undefined` when it is not a Quest Flow branch.
 */
export const parseQuestFlowBranch = (
  refOrBranch: string,
): QuestFlowBranchTarget | undefined => {
  const branch = refOrBranch.startsWith("refs/heads/")
    ? refOrBranch.slice("refs/heads/".length)
    : refOrBranch;
  const q = QUEST_BRANCH.exec(branch);
  if (q) return { kind: "quest", number: Number(q[1]), branch };
  const e = EPIC_BRANCH.exec(branch);
  if (e) return { kind: "epic", number: Number(e[1]), branch };
  const b = BATCH_BRANCH.exec(branch);
  if (b) return { kind: "batch", job: b[1]!, branch };
  return undefined;
};

/**
 * Canonical Quest Flow branch name for a loose quest (`q/<shortId>`) or an
 * epic (`e/<epicNumber>`).
 */
export const questFlowBranchOf = (
  item: { kind: "quest"; shortId: number } | { kind: "epic"; number: number },
): string => (item.kind === "epic" ? `e/${item.number}` : `q/${item.shortId}`);

/**
 * The one branch of a run that works several quests, or one it files
 * (#Q5816): `b/<first 8 characters of the job id>`, for the prompts that
 * opt in (`work-loose-quests`, `work-feedback`, `dependency-update`). Each
 * quest the run accepts records it, and the Lander lands them from there.
 */
export const batchBranchOf = (jobId: string): string =>
  `b/${jobId.slice(0, 8)}`;

/** Whether `branch` is a run's `b/<job>` branch. */
export const isBatchBranch = (branch?: string): boolean =>
  !!branch && BATCH_BRANCH.test(branch);

/**
 * The local branch any other write job on no single quest or epic starts on
 * (#Q5776, e.g. `plan-requirements` before it switches to `u/<n>`). Bay
 * makes its worktree there, and it is never pushed.
 */
export const scratchBranchOf = (jobName: string): string =>
  `scratch/${jobName}`;

/** Whether `branch` is a job's local start branch, never pushed. */
export const isScratchBranch = (branch?: string): boolean =>
  !!branch?.startsWith("scratch/");

/**
 * Whether a job's branch may be recorded as the branch a quest was worked
 * on (#Q5815): never a job's scratch start branch, which is never pushed,
 * nor the landing job's `lore/land`, which is never a source.
 */
export const isRecordableQuestBranch = (branch?: string): branch is string =>
  !!branch && !isScratchBranch(branch) && branch !== "lore/land";
