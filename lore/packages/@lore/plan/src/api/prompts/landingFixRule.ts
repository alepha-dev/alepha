import type { CodeProvider } from "@lore/core/schemas";

import { QUEST_NEEDS_ANSWER_TAG } from "../schemas/questPresets.ts";
import { verifyWords } from "./verifyWords.ts";

/**
 * A landing item waiting on a fix (#Q5102): a quest or epic completed, its
 * commit dropped by the landing job, tagged needs-answer. Fixed on the
 * branch it was recorded on, which may still hold the commits of quests that
 * landed: the run replays only those still landing (#Q5820). A work run
 * (`work-epic` / `work-quest`) invoked on it follows the branch-repair
 * contract and neither accepts nor completes anything, so the item stays
 * `landing` throughout and its pushed branch is ready to land again.
 *
 * - `item`: what the run works, "the quest" or "the epic";
 * - `quests`: whose comments and tags it reads and clears.
 */
export const landingFixRule = (input: {
  item: string;
  quests: string;
  codeProvider?: CodeProvider;
  verifyCommand?: string;
}): string => `## A ${input.item.replace(/^the /, "")} that is landing

If ${input.item} is \`landing\` (its work completed, its branch not merged yet) and tagged \`${QUEST_NEEDS_ANSWER_TAG}\`, Lore's landing run left its branch out of a batch, and this run fixes what kept it out. That replaces the steps above:

- You are already on the branch the quests were worked on (or check out the branch \`quest_get\` names as theirs, else its \`q/<id>\` / \`e/<n>\` branch). Read the landing run's comment on ${input.quests} (why it was left out, and what it would take).
- The branch may still hold commits of quests that already landed: a landing run lands a branch quest by quest and never rewrites it. Rebase it onto the latest base branch keeping **only the commits of quests still \`landing\`** (\`quest_get\` each quest a commit names; drop the commits of the quests already completed, whose copies are on the base), one commit per quest, never dropping recent base fixes or merging base into the branch. Fix what failed in the commit of the quest it belongs to, run ${verifyWords(input)}, and push with \`--force-with-lease\`.
- Never \`quest_accept\` and never \`quest_complete\`: ${input.quests} stay \`landing\` from start to end. Pushing the fixed branch makes it ready for the next landing batch.
- The worktree may be the one the run that worked the branch kept: read \`git status\` first, and discard leftovers that are no quest's commit.
- Once green, remove the tag \`${QUEST_NEEDS_ANSWER_TAG}\` from ${input.quests} with \`quest_update\`, keeping their other tags, and say what changed with \`quest_comment_add\`. Do the same for each landing quest of the branch the landing run dropped only because it needed this one (its comment says \`needs #Q<id>\`), once its commit replays cleanly on the fix.
- If the fix needs a decision that is not yours, leave the tag, write the question in a comment, and stop.`;
