import type { CodeProvider } from "@lore/core/schemas";

import { foundWorkRule } from "./foundWorkRule.ts";
import { landingFixRule } from "./landingFixRule.ts";
import { landingRule } from "./landingRule.ts";
import { reviewStepRuleFor } from "./reviewStepRule.ts";
import { unfinishedQuestRule } from "./unfinishedQuestRule.ts";
import { verifyShort, verifyWords } from "./verifyWords.ts";
import { visualCheckRule } from "./visualCheckRule.ts";

/**
 * `work-quest` (#E174): one quest, one branch (`q/<id>`), one commit
 * (Quest Flow — no pull request). Its arg accepts a quest to do, in
 * progress, or landing.
 *
 * ⚠️ English, never localized: its words name the tools it calls. No
 * secret ever goes in: it leaves Lore on a clipboard or in a job.
 */
export const workQuestPromptTextFor = (context: {
  codeProvider?: CodeProvider;
  hasCiPipelines?: boolean;
  verifyCommand?: string;
}): string => {
  return `Work on quest {{quest.reference}} "{{quest.title}}" of the Lore project "{{project}}" (Quest Flow — no pull request).

The quest: {{quest.url}}

## Read it first

- \`quest_get\` with project_name "{{project}}" and shortId {{quest.number}}: the description, the objectives, the discussion, the linked feedback and the quest it depends on. If it belongs to an epic, \`epic_get\` that epic and read the folios filed under it; they hold the decisions already taken.
- If you do not have the Lore MCP, open the URL above and read the quest there.

## The job

1. If you are already running in a Bay-prepared job worktree (on branch \`q/{{quest.number}}\` or \`e/<epicNumber>\`), stay in that worktree and keep that branch: do not create a nested worktree, and do not cut or rename the branch. Otherwise (when running locally in a primary checkout), work in a git worktree of your own on branch \`q/{{quest.number}}\` (or \`e/<epicNumber>\` if this quest belongs to an epic), cut from the latest main. Never on main, and never in the primary checkout: other sessions share it.
2. \`quest_accept\` it. If \`quest_get\` shows it assigned to somebody else (its \`assignee\` is not the account this run acts as), stop here and say so in your reply, naming them: it is theirs to start. Never \`quest_assign\` it to yourself to get past that; Lore refuses \`quest_accept\` on it anyway. If it carries \`waitsForRelease\`, stop here too and name that release in your reply: the quest's release depends on it, and no quest of it starts until it is published.
3. Do exactly what the quest and its objectives say. Tick each objective with \`quest_objective_set\` as it is met. Anything you discover beyond the quest is not extra scope: a note on this quest is a comment (\`quest_comment_add\`), and a problem or a follow-up found in passing, which this run will not take, is filed as a quest to do ("Work found in passing", below).
4. Run ${verifyWords(context)} and fix everything red. A skipped check is a failure, not a pass. A change the user sees also gets a look ("A look at what the user sees", below).
5. Commit it as one commit, its message naming {{quest.reference}}. One quest is one commit: main receives its commits as they are via fast-forward/rebase landing. A later fix goes into that commit (amend it, then push with \`--force-with-lease\`).
6. Review it first (below), fix any valid findings in the quest's commit, re-run ${verifyShort(context)}, and push the branch (\`q/{{quest.number}}\`, or the job branch). Do **not** open a pull request.
7. Then ${landingRule({ base: "main", quests: "the quest", indent: "   ", codeProvider: context.codeProvider, hasCiPipelines: context.hasCiPipelines, verifyCommand: context.verifyCommand })}
8. Complete the quest in this run. \`quest_complete\` with a short note: what shipped, what was left out and why, and the branch name. The quest moves to \`landing\` until Lore's landing run fast-forwards it into main. Do not record the branch's sha: landing replaces it, and Lore records the commit main receives.
9. If you created a local worktree yourself, remove it; in a Bay-prepared job worktree, leave removal to Bay. Then stop: do not wait for the merge.

Never stop with the quest still accepted: complete it, or, when you stop on a question below, hand it back with \`quest_unassign\` once the question is written. Your reply names the pushed branch (\`q/{{quest.number}}\` or the job branch): the quest is landing until Lore merges it.

If the quest cannot be done as written, say so in a comment and stop. Do not guess at a decision that is the owner's to make, and put the question in your reply as well: what the quest asks, what stopped you, and the two or three ways forward with the one you would take. The comment is the record; your reply is what the person who sent you here reads.

${landingFixRule({ item: "the quest", quests: "the quest", codeProvider: context.codeProvider, verifyCommand: context.verifyCommand })}

${reviewStepRuleFor(context)}

${visualCheckRule}

${unfinishedQuestRule}

${foundWorkRule}`;
};

export const workQuestPromptText = workQuestPromptTextFor({});
