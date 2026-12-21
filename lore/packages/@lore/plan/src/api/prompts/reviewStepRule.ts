import { type VerifyContext, verifyWords } from "./verifyWords.ts";

/**
 * The review every work prompt runs before its branch may land
 * (#Q4332): nobody reviews a job's branch after its run (Lore lands
 * it once green), so the review is in the run. A sub-agent reads the change
 * cold; it never gets the author's reasoning, since a reviewer that shares it
 * agrees with it.
 */
export const reviewStepRuleFor = (
  context?: VerifyContext,
): string => `## The review, before the branch may land

Before you push the final branch and mark the work \`landing\`, start a sub-agent to review it deeply, and wait for its findings in the same turn (in the foreground, never left to run in the background): a run that ends its turn waiting on a sub-agent or a background command exits unfinished. One round:

- Give it the diff against main, the quests with their objectives, and the repository's AGENTS.md or CLAUDE.md. Never your own reasoning or notes: a reviewer that shares them agrees with them.
- Ask it for bugs (a case the change gets wrong, with the input that shows it), for work beyond or short of each quest's objectives, and for anything the repository's instructions require that the change lacks.
- Fix each finding that holds in the commit of the quest it belongs to, run ${verifyWords(context)} again, and push. A finding you leave is a comment on its quest, as "A quest not fully done" says.
- Your reply says what the review found and what you fixed.`;

/**
 * The rule with the fallback wording, for a prompt with no project context.
 */
export const reviewStepRule = reviewStepRuleFor();
