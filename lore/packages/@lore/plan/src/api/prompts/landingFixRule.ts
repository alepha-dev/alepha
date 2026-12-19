import type { CodeProvider } from "@lore/core/schemas";

import { QUEST_NEEDS_ANSWER_TAG } from "../schemas/questPresets.ts";

/**
 * A landing item waiting on a fix (#Q5102, reconciled with `fix-pr` in
 * #Q5545): a quest or epic completed, its pull request skipped by the landing
 * job, tagged needs-answer. The dedicated `fix-pr` prompt handles general PR
 * repair from PR UI surfaces; when a work run (`work-epic` / `work-quest`) is
 * still invoked on a landing item tagged `needs-answer`, it follows the same
 * branch-repair contract and neither accepts nor completes anything so the
 * item stays `landing` throughout and the new head sha makes the pull request
 * ready to land again (#Q5101).
 *
 * - `item`: what the run works, "the quest" or "the epic";
 * - `quests`: whose comments and tags it reads and clears.
 */
export const landingFixRule = (input: {
  item: string;
  quests: string;
  codeProvider?: CodeProvider;
}): string => `## A ${input.item.replace(/^the /, "")} that is landing

If ${input.item} is \`landing\` (its work completed, its branch not merged yet) and tagged \`${QUEST_NEEDS_ANSWER_TAG}\`, Lore's landing run left its branch out of a batch, and this run fixes what kept it out. That replaces the steps above:

- You are already on the branch (or check out its \`q/<id>\` / \`e/<n>\` branch). Read the landing run's comment on ${input.quests} (why it was left out, and what it would take).
- Rebase onto the latest base branch if needed (preserving one commit per quest, never dropping recent base fixes or merging base into the branch), fix what failed in the commit of the quest it belongs to, run \`alepha verify\` when available (or the project's equivalent checks), and push with \`--force-with-lease\`.
- Never \`quest_accept\` and never \`quest_complete\`: ${input.quests} stay \`landing\` from start to end. Pushing the fixed branch makes it ready for the next landing batch.
- Once green, remove the tag \`${QUEST_NEEDS_ANSWER_TAG}\` from ${input.quests} with \`quest_update\`, keeping their other tags, and say what changed with \`quest_comment_add\`.
- If the fix needs a decision that is not yours, leave the tag, write the question in a comment, and stop.`;
