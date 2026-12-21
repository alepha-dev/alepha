/**
 * Canonical Quest Flow branch target parsed from a Git branch name (#E241, #Q5713):
 * - `q/<id>` → Loose Quest `#Q<id>`
 * - `e/<n>` → Epic `#E<n>`
 */
export type QuestFlowBranchTarget =
  | { kind: "quest"; number: number; branch: string }
  | { kind: "epic"; number: number; branch: string };

const QUEST_BRANCH = /^q\/([1-9]\d{0,8})$/;
const EPIC_BRANCH = /^e\/([1-9]\d{0,8})$/;

/**
 * Parse a Quest Flow branch name (`q/<id>` or `e/<n>`, with or without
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
 * The local branch a write job on no single quest or epic starts on (#Q5776):
 * `work-loose-quests`, `dependency-update`, `work-feedback`. Bay makes its
 * worktree there, and it is never pushed: each quest the run works goes on
 * its own `q/<id>`, the only branches the Lander stacks with `e/<n>`.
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
