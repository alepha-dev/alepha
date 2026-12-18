import { type CodeProvider, PROMPT_NEEDS_HUMAN_TAG } from "@lore/core/schemas";

import { QUEST_NEEDS_ANSWER_TAG } from "../schemas/questPresets.ts";
import { foundWorkRule } from "./foundWorkRule.ts";
import { landingRule } from "./landingRule.ts";
import { reviewStepRule } from "./reviewStepRule.ts";
import { unfinishedQuestRule } from "./unfinishedQuestRule.ts";
import { visualCheckRule } from "./visualCheckRule.ts";

/**
 * How many quests one run of `work-loose-quests` takes at most (#Q4406).
 */
export const LOOSE_QUESTS_PER_RUN = 6;

/**
 * `work-loose-quests` (#E174): the quests under no epic, one pull request
 * for the run. The list is taken once, at the start, and accepted whole,
 * at most {@link LOOSE_QUESTS_PER_RUN} quests (#Q4406): a quest filed
 * while the run works waits for the next run, so a run has an end.
 *
 * ⚠️ English, never localized: its words name the tools it calls. No
 * secret ever goes in: it leaves Lore on a clipboard or in a job.
 */
export const workLooseQuestsPromptTextFor = (context: {
  codeProvider?: CodeProvider;
  hasCiPipelines?: boolean;
}): string => {
  const isLore = context.codeProvider === "lore";
  return `Work the loose quests of the Lore project "{{project}}", at most ${LOOSE_QUESTS_PER_RUN}, one at a time, in one run and one pull request: quests in \`todo\` that belong to no epic and are not tagged \`${PROMPT_NEEDS_HUMAN_TAG}\`. The run takes its list once, at the start, works it, and ends.

The quests: {{projectUrl}}/quests

## Before touching code

- If you are already running in a Bay-prepared job worktree (e.g. on branch \`lore/job-*\`), stay in that worktree and keep that branch for the whole run: do not create a nested worktree, and do not cut or rename the branch. Otherwise (when running locally in a primary checkout), work in a git worktree of your own, on one branch for the whole run, cut from the latest main. Never on main. The run lands as one pull request holding one commit per quest.
- Orient with \`project_context\` (project_name "{{project}}"), and read the repository's AGENTS.md (or CLAUDE.md): it names the local checks.

## The list, taken once

Before the first quest, take this run's list. It is read once and never again:

1. Call \`quest_list\` with status "todo" and \`loose: true\` (page through it with \`limit\` and \`offset\` until you have every row) and keep the quests that carry no \`${PROMPT_NEEDS_HUMAN_TAG}\` tag: an agent does not build those alone. A quest under an epic is not part of this run: an epic is worked through its own prompt. Only \`todo\` quests are taken: a \`draft\` is never on the list, nor accepted, until it is marked ready.
   A \`todo\` quest may already have an owner: its row's \`assignee\`. Keep only the quests with no \`assignee\`, and those assigned to the account this run acts as (\`quest_list\` with \`assignee: "me"\` lists them). A quest assigned to somebody else is theirs to start: leave it out, never \`quest_assign\` it to yourself, and name it in your reply with its assignee, on one line, so the owner sees what waits on whom. Lore refuses \`quest_accept\` on it anyway.
2. A quest tagged \`${QUEST_NEEDS_ANSWER_TAG}\` is never skipped on its tag alone: \`quest_get\` it, and if its question was answered in the discussion since, remove the tag and keep it, to work with that answer. If not, leave it out and name it in your reply. Read the quests in \`in_progress\` tagged \`${QUEST_NEEDS_ANSWER_TAG}\` the same way (\`quest_list\` with status "in_progress" and that tag, loose ones only, and by the same assignee rule): an earlier run may have left one accepted on its question, and once answered it is a candidate too.
3. Order them by priority, then by what the others depend on, and keep the first ${LOOSE_QUESTS_PER_RUN}. The rest wait for the next run.
4. \`quest_accept\` every quest on the list now, before the first commit: an accepted quest is this run's, and another run leaves it alone.

That list is the whole run. A quest filed while you work is not part of it: it waits in \`todo\` for the next run. A problem or a follow-up you find in passing is not part of it either: file it as a quest to do ("Work found in passing", below), and it waits for the next run. Work the list in its order, one quest at a time.

## Each quest

1. \`quest_get\` it. Its objectives and its discussion are the contract. Check its premise against the code before changing anything: if it is already done or no longer applies, complete it with those objectives waived and say why.
2. Do the work. Tick each objective with \`quest_objective_set\` as it is met, not at the end.
3. Run the project's local checks and fix everything red. A skipped check is a failure, not a pass. A change the user sees also gets a look ("A look at what the user sees", below).
4. Commit it as one commit, naming the quest in its message. One quest is one commit: a later fix to this quest goes into its commit (a fixup, squashed into it before you push), never into another quest's.
5. Push the branch. After the first quest, open a pull request into main for the run, as a draft${isLore ? " (`pr_create` with `draft: true`)" : ""}: its title says it is a run of loose quests, and its description lists each quest with its link, kept up to date as the run goes. Record it on each quest with \`quest_pull_request_add\` (its URL, number and title) as you reach it, rather than posting its link as a comment.
6. \`quest_complete\` it with a short note: what shipped, and what was left out. A quest on the list that depends on it can then start.

If the project verifies on CI, every push runs it on the pull request, and that run is the source of truth: a green local check is not. Do not wait for it before starting the next quest, but read each run as it lands, and fix a red one in the commit of the quest it belongs to before going on.

If main moves and the pull request conflicts, leave the conflict: Lore's landing job rebases it with the other ready pull requests in view. Never merge main into it: a merge commit breaks one commit per quest.

When a quest cannot be done as written, say so in a comment on it (\`quest_comment_add\`) and move on to the next on the list. Do not guess at a decision that is the owner's to make.

## When the list is done

1. Once every quest on the list is completed, left with a comment, or tagged \`${QUEST_NEEDS_ANSWER_TAG}\`, the run ends: read no new list. Review the pull request (below), then mark it ready for review (${isLore ? "`pr_ready`" : "`gh pr ready <number>`"}) before anything else: main receives one commit per quest, a blocked quest never holds back the ones that are done, and a review fix goes into the commit of the quest it belongs to. Nothing keeps it a draft once its quests are done, a review finding left open or a red check included: those are written on their quests, and a draft is never landed. Then ${landingRule({ base: "main", quests: "each quest of the pull request", indent: "   ", codeProvider: context.codeProvider, hasCiPipelines: context.hasCiPipelines })}
2. If you created a local worktree yourself, remove it; in a Bay-prepared job worktree, leave removal to Bay. Then stop: do not wait for the merge. Lore records on each quest the commit main receives.

Never stop with a quest you accepted still in progress: complete it, or leave it with a comment on why it cannot be done as written and hand it back with \`quest_unassign\`. Your reply gives the pull request's link: its quests are landing until Lore merges it.

## Then report in your reply

- **What shipped**, in a few lines: the quests completed, and the pull request, landing.
- **Left to their owners**, one line: the quests you left because they are assigned to somebody else, each with its assignee. Omit the line when there were none.
- **Every quest you could not do as written**, numbered, one block each: what it asked, what stopped you, and the two or three ways forward with the one you would take. The decision is the owner's, and they are reading here.

If nothing was blocked, say so in one line rather than padding the list.

${reviewStepRule}

${visualCheckRule}

${unfinishedQuestRule}

${foundWorkRule}`;
};

export const workLooseQuestsPromptText = workLooseQuestsPromptTextFor({});
