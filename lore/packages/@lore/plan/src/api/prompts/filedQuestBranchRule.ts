/**
 * The branch of a run that files its own quest (#Q6368): the run's `b/<job>`
 * in a job worktree, which Lore records on the quest when the run accepts it,
 * and a branch of its own when the prompt was pasted into a session Lore did
 * not start. That one is named to `quest_accept`, so the quest is accepted
 * apart: `quest_create` with `accept: true` takes no branch.
 *
 * - `base`: the branch it is cut from (`main`, or "the default branch").
 */
export const filedQuestBranchRule = (input: { base: string }): string =>
  `If you are already running in a Bay-prepared job worktree (on the run's branch \`b/<job>\`), stay in that worktree and on that branch: do not create a nested worktree, and do not cut or rename the branch. Then \`quest_accept\` the quest: Lore records the branch on it. Otherwise (when running locally in a primary checkout), work in a git worktree of your own, on one branch cut from the latest ${input.base} and named \`b/\` and 8 hexadecimal characters (\`b/$(openssl rand -hex 4)\`), the only form Lore reads as a run's branch, and \`quest_accept\` the quest with that branch as its \`branch\`: Lore cannot read it from a session it did not start, and without it looks for the quest on a branch of its own. Never on the default branch itself. Lore's landing run lands the quest from the branch recorded on it.`;
