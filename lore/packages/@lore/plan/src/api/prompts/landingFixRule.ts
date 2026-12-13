import { QUEST_NEEDS_ANSWER_TAG } from "../schemas/questPresets.ts";

/**
 * A landing item waiting on a fix (#Q5102): a quest or epic completed, its
 * pull request skipped by the landing job, tagged needs-answer. A work run
 * on it fixes the pull request on its own branch and neither accepts nor
 * completes anything: the item stays `landing` throughout, and the new head
 * sha makes the pull request ready to land again (#Q5101).
 *
 * - `item`: what the run works, "the quest" or "the epic";
 * - `quests`: whose comments and tags it reads and clears.
 */
export const landingFixRule = (input: {
  item: string;
  quests: string;
}): string => `## A ${input.item.replace(/^the /, "")} that is landing

If ${input.item} is \`landing\` (its work completed, its pull request not merged) and tagged \`${QUEST_NEEDS_ANSWER_TAG}\`, Lore's landing job left its pull request out of a batch, and this run fixes what kept it out. That replaces the steps above:

- You are already on the pull request's branch. Read the landing job's comment on ${input.quests} (why it was left out, and what it would take), and the pull request's checks.
- Fix it on this branch, each fix in the commit of the quest it belongs to. Run the local checks, push with \`--force-with-lease\`, and wait on CI as the steps above say.
- Never \`quest_accept\` and never \`quest_complete\`: ${input.quests} stay \`landing\` from start to end. The push is what makes the pull request ready to land again.
- Then remove the tag \`${QUEST_NEEDS_ANSWER_TAG}\` from ${input.quests} with \`quest_update\`, keeping their other tags, and say what changed with \`quest_comment_add\`.
- If the fix needs a decision that is not yours, leave the tag, write the question in a comment, and stop.`;
