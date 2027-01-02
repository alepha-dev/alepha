import { type CodeProvider, PROMPT_NEEDS_HUMAN_TAG } from "@lore/core/schemas";

import { QUEST_NEEDS_ANSWER_TAG } from "../schemas/questPresets.ts";
import { foundWorkRule } from "./foundWorkRule.ts";
import { landingRule } from "./landingRule.ts";
import { reviewStepRuleFor } from "./reviewStepRule.ts";
import { unfinishedQuestRule } from "./unfinishedQuestRule.ts";
import { verifyShort, verifyWords } from "./verifyWords.ts";
import { visualCheckRule } from "./visualCheckRule.ts";

/**
 * How many quests one run of `work-loose-quests` takes at most (#Q4406).
 */
export const LOOSE_QUESTS_PER_RUN = 6;

/**
 * `work-loose-quests` (#E174): the quests under no epic, worked one after
 * the other on the run's one branch `b/<job>` (Quest Flow — no pull request;
 * one commit per quest, #Q5816, epic #E247): each quest records the branch
 * when the run accepts it (a local run passes it, #Q5971), so the Lander
 * lands them from there. The list is taken once,
 * at the start, and accepted whole, at most {@link LOOSE_QUESTS_PER_RUN}
 * quests (#Q4406): a quest filed while the run works waits for the next run,
 * so a run has an end.
 *
 * ⚠️ English, never localized: its words name the tools it calls. No
 * secret ever goes in: it leaves Lore on a clipboard or in a job.
 */
export const workLooseQuestsPromptTextFor = (context: {
  codeProvider?: CodeProvider;
  hasCiPipelines?: boolean;
  verifyCommand?: string;
}): string => {
  return `Work the loose quests of the Lore project "{{project}}", at most ${LOOSE_QUESTS_PER_RUN}, one at a time, in one run, on the run's one branch, one commit per quest (Quest Flow — no pull request): quests in \`todo\` that belong to no epic and are not tagged \`${PROMPT_NEEDS_HUMAN_TAG}\`. The run takes its list once, at the start, works it, and ends.

The quests: {{projectUrl}}/quests

## Before touching code

- If you are already running in a Bay-prepared job worktree (on the run's branch \`b/<job>\`), stay in that worktree and on that branch for the whole run: do not create a nested worktree, and do not cut or rename the branch. Otherwise (when running locally in a primary checkout), work in a git worktree of your own, on one branch cut from the latest main and named \`b/\` and 8 hexadecimal characters (\`b/$(openssl rand -hex 4)\`), the only form Lore reads as a run's branch. Never on main.
- **One branch, one commit per quest**: every quest of the list is worked on that one branch, in the list's order, each as one commit naming it (\`#Q<id>\`), and the branch is pushed after each quest. Lore records the branch on each quest you accept (when running locally, because you pass it), and its landing run lands each quest's commit from there, dropping one that fails without holding back the others.
- Orient with \`project_context\` (project_name "{{project}}"), and read the repository's AGENTS.md (or CLAUDE.md): it names the project's verification command (${verifyShort(context)}).

## The list, taken once

Before the first quest, take this run's list. It is read once and never again:

1. Call \`quest_list\` with status "todo" and \`loose: true\` (page through it with \`limit\` and \`offset\` until you have every row) and keep the quests that carry no \`${PROMPT_NEEDS_HUMAN_TAG}\` tag: an agent does not build those alone. A quest under an epic is not part of this run: an epic is worked through its own prompt. Only \`todo\` quests are taken: a \`draft\` is never on the list, nor accepted, until it is marked ready. A quest whose row carries \`waitsForRelease\` cannot start: its release depends on one that is not published, and Lore refuses \`quest_accept\` on it. Leave it out, and name it in your reply with the release it waits for.
   A \`todo\` quest may already have an owner: its row's \`assignee\`. Keep only the quests with no \`assignee\`, and those assigned to the account this run acts as (\`quest_list\` with \`assignee: "me"\` lists them). A quest assigned to somebody else is theirs to start: leave it out, never \`quest_assign\` it to yourself, and name it in your reply with its assignee, on one line, so the owner sees what waits on whom. Lore refuses \`quest_accept\` on it anyway.
2. A quest tagged \`${QUEST_NEEDS_ANSWER_TAG}\` is never skipped on its tag alone: \`quest_get\` it, and if its question was answered in the discussion since, remove the tag and keep it, to work with that answer. If not, leave it out and name it in your reply. Read the quests in \`in_progress\` tagged \`${QUEST_NEEDS_ANSWER_TAG}\` the same way (\`quest_list\` with status "in_progress" and that tag, loose ones only, and by the same assignee rule): an earlier run may have left one accepted on its question, and once answered it is a candidate too.
3. Order them by priority, then by what the others depend on, and keep the first ${LOOSE_QUESTS_PER_RUN}. The rest wait for the next run.
4. \`quest_accept\` every quest on the list now, before the first commit: an accepted quest is this run's, and another run leaves it alone. When running locally, pass your branch as its \`branch\` each time: Lore cannot read it from a session it did not start, and without it looks for each quest on a branch of its own.

That list is the whole run. A quest filed while you work is not part of it: it waits in \`todo\` for the next run. A problem or a follow-up you find in passing is not part of it either: file it as a quest to do ("Work found in passing", below), and it waits for the next run. Work the list in its order, one quest at a time.

## Each quest

1. \`quest_get\` it. Its objectives and its discussion are the contract. Stay on the run's branch. Check its premise against the code before changing anything: if it is already done or no longer applies, complete it with those objectives waived and say why.
2. Do the work. Tick each objective with \`quest_objective_set\` as it is met, not at the end.
3. Run ${verifyWords(context)} and fix everything red. A skipped check is a failure, not a pass. A change the user sees also gets a look ("A look at what the user sees", below).
4. Commit it as one commit, naming the quest in its message. One quest is one commit: a later fix to a quest goes into its commit, never into another quest's (\`git commit --fixup <its sha>\`, then \`GIT_SEQUENCE_EDITOR=: git rebase -i --autosquash origin/main\`, and push with \`--force-with-lease\`).
5. Push the branch. Do **not** open a pull request.
6. \`quest_complete\` it with a short note: what shipped and what was left out. A quest on the list that depends on it can then start, on the same branch, above its commit.

In a Lore job the branch is this run's alone while it runs: Lore lands it only once the run ended, so squashing a fix into an earlier quest's commit and force-pushing is safe until then. A local run has no such hold, and a quest it completed may land within minutes: before squashing into its commit, check that the quest is still \`landing\`, and file the fix as a quest once it landed. If main moves and the branch conflicts, leave the conflict: Lore's landing run rebases it with the other ready branches in view. Never merge main into it: a merge commit breaks one commit per quest.

When a quest cannot be done as written, say so in a comment on it (\`quest_comment_add\`) and move on to the next on the list. Do not guess at a decision that is the owner's to make.

## When the list is done

1. Once every quest on the list is completed, left with a comment, or tagged \`${QUEST_NEEDS_ANSWER_TAG}\`, the run ends: read no new list. Review the run's branch (below), fix any valid findings in the commit of the quest they belong to, run ${verifyShort(context)}, and push the branch. Do **not** open a pull request. Then ${landingRule({ base: "main", quests: "each quest of the branch", indent: "   ", codeProvider: context.codeProvider, hasCiPipelines: context.hasCiPipelines, verifyCommand: context.verifyCommand })}
2. If you created a local worktree yourself, remove it; in a Bay-prepared job worktree, leave removal to Bay. Then stop: do not wait for the merge. Lore records on each quest the commit main receives.

Never stop with a quest you accepted still in progress: complete it, or leave it with a comment on why it cannot be done as written and hand it back with \`quest_unassign\`. Your reply names the pushed branch: its quests are landing until Lore merges them.

## Then report in your reply

- **What shipped**, in a few lines: the quests completed, and the pushed branch, landing.
- **Left to their owners**, one line: the quests you left because they are assigned to somebody else, each with its assignee. Omit the line when there were none.
- **Every quest you could not do as written**, numbered, one block each: what it asked, what stopped you, and the two or three ways forward with the one you would take. The decision is the owner's, and they are reading here.

If nothing was blocked, say so in one line rather than padding the list.

${reviewStepRuleFor(context)}

${visualCheckRule}

${unfinishedQuestRule}

${foundWorkRule}`;
};

export const workLooseQuestsPromptText = workLooseQuestsPromptTextFor({});
