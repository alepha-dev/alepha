import type { CodeProvider } from "@lore/core/schemas";

import { foundWorkRule } from "./foundWorkRule.ts";
import { landingFixRule } from "./landingFixRule.ts";
import { landingRule } from "./landingRule.ts";
import { reviewStepRule } from "./reviewStepRule.ts";
import { unfinishedQuestRule } from "./unfinishedQuestRule.ts";
import { visualCheckRule } from "./visualCheckRule.ts";

/**
 * `work-quest` (#E174): one quest, one branch, one pull request, one
 * commit. Its arg accepts a quest to do or in progress.
 *
 * ⚠️ English, never localized: its words name the tools it calls. No
 * secret ever goes in: it leaves Lore on a clipboard or in a job.
 */
export const workQuestPromptTextFor = (context: {
  codeProvider?: CodeProvider;
  hasCiPipelines?: boolean;
}): string => {
  const isLore = context.codeProvider === "lore";
  return `Work on quest {{quest.reference}} "{{quest.title}}" of the Lore project "{{project}}".

The quest: {{quest.url}}

## Read it first

- \`quest_get\` with project_name "{{project}}" and shortId {{quest.number}}: the description, the objectives, the discussion, the linked feedback and the quest it depends on. If it belongs to an epic, \`epic_get\` that epic and read the folios filed under it; they hold the decisions already taken.
- If you do not have the Lore MCP, open the URL above and read the quest there.

## The job

1. If you are already running in a Bay-prepared job worktree (e.g. on branch \`lore/job-*\`), stay in that worktree and keep that branch: do not create a nested worktree, and do not cut or rename the branch. Otherwise (when running locally in a primary checkout), work in a git worktree of your own, on a branch cut from the latest main and named after the quest. Never on main, and never in the primary checkout: other sessions share it.
2. \`quest_accept\` it. If \`quest_get\` shows it assigned to somebody else (its \`assignee\` is not the account this run acts as), stop here and say so in your reply, naming them: it is theirs to start. Never \`quest_assign\` it to yourself to get past that; Lore refuses \`quest_accept\` on it anyway.
3. Do exactly what the quest and its objectives say. Tick each objective with \`quest_objective_set\` as it is met. Anything you discover beyond the quest is not extra scope: a note on this quest is a comment (\`quest_comment_add\`), and a problem or a follow-up found in passing, which this run will not take, is filed as a quest to do ("Work found in passing", below).
4. Run the project's local checks (its AGENTS.md or CLAUDE.md names them) and fix everything red. A skipped check is a failure, not a pass. A change the user sees also gets a look ("A look at what the user sees", below).
5. Commit it as one commit, its message naming {{quest.reference}}. One quest is one commit: the pull request is rebase-merged, so main receives its commits as they are. A later fix goes into that commit (amend it, then push with \`--force-with-lease\`).
6. Push the branch and open a pull request into main${isLore ? " with `pr_create`" : ""}. Its title names {{quest.reference}}, and its description links the quest. Record it on the quest with \`quest_pull_request_add\` (its URL, number and title), rather than posting its link as a comment.
7. If the project verifies on CI, the run on the pull request is the source of truth and a green local check is not: wait for it, or carry on with something else and read it when it lands. Fix and push again until it is green.
8. Review it first (below), then, once the review's fixes are pushed, ${landingRule({ base: "main", quests: "the quest", indent: "   ", codeProvider: context.codeProvider, hasCiPipelines: context.hasCiPipelines })}
9. Complete the quest in this run. \`quest_complete\` with a short note: what shipped, what was left out and why, and the pull request. Completing it while its pull request is open makes it \`landing\`: Lore completes it when the pull request merges. Do not record the branch's sha: the rebase merge replaces it, and Lore records the commit main receives. A fix after that, for a red run or a review, still goes into the quest's one commit.
10. If you created a local worktree yourself, remove it; in a Bay-prepared job worktree, leave removal to Bay. Then stop: do not wait for the merge.

Never stop with the quest still accepted: complete it, or, when you stop on a question below, hand it back with \`quest_unassign\` once the question is written. Your reply gives the pull request's link: the quest is landing until Lore merges it.

If the quest cannot be done as written, say so in a comment and stop. Do not guess at a decision that is the owner's to make, and put the question in your reply as well: what the quest asks, what stopped you, and the two or three ways forward with the one you would take. The comment is the record; your reply is what the person who sent you here reads.

${landingFixRule({ item: "the quest", quests: "the quest", codeProvider: context.codeProvider })}

${reviewStepRule}

${visualCheckRule}

${unfinishedQuestRule}

${foundWorkRule}`;
};

export const workQuestPromptText = workQuestPromptTextFor({});
