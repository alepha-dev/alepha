import type { CodeProvider } from "@lore/core/schemas";

import { QUEST_NEEDS_ANSWER_TAG } from "../schemas/questPresets.ts";
import { QuestLandingService } from "../services/QuestLandingService.ts";
import { foundWorkRule } from "./foundWorkRule.ts";
import { LANDING_ROUNDS, LANDING_WATCH_MINUTES } from "./landingRule.ts";

/**
 * How many references a pull request's text may carry before the rest is
 * linked by hand: the trail attaches at most this many (`PlanGitHubTrail`).
 */
export const LANDING_REFERENCES = 20;

/**
 * `land-pull-requests` (#Q5100, epic #E211): one run lands one project's
 * batch, which the server picked and stored before the run. It stacks the
 * batch's job pull requests onto the latest base in one landing pull request
 * on `lore/land`, skips the ones too hard to land, and ends once that pull
 * request is green. The merge is the lander's policy, and the completion of
 * the quests is the server's merge hook: the run merges, closes and
 * completes nothing.
 *
 * Never started by a trigger of its own: the lander starts it. The batch is
 * appended by `PlanPrompts.prepareLandPullRequests`.
 *
 * ⚠️ English, never localized: its words name the tools it calls. No
 * secret ever goes in: it leaves Lore on a clipboard or in a job.
 */
export const landPullRequestsPromptTextFor = (context: {
  codeProvider?: CodeProvider;
  hasCiPipelines?: boolean;
}): string => {
  const isLore = context.codeProvider === "lore";
  const useLoreCi = isLore && Boolean(context.hasCiPipelines);
  const openPr = isLore
    ? "4. Push, and open **one** landing pull request into the base branch with `pr_create` (ready for review, `draft: false`)."
    : "4. Push, and open **one** landing pull request into the base branch, ready for review (not a draft).";
  const watchChecks = useLoreCi
    ? `- Run Lore CI on \`${QuestLandingService.LANDING_BRANCH}\` inside this job's write slot: list enabled \`pull_request\` pipelines with \`ci_pipeline_list\`, invoke \`ci_run\` for each matching pipeline (with bounded \`waitSeconds <= 30\`), and poll \`ci_run_get\` / inspect failures with \`ci_job_logs\` (at most ${LANDING_WATCH_MINUTES} minutes per round) until \`pr_get\` reports green checks.`
    : isLore
      ? `- Check commit statuses on the landing pull request with \`pr_get\`: when no statuses are reported (\`checks: "none"\`), your local checks are the verification and Lore merges once ready; when statuses are pending, wait with a bound of at most ${LANDING_WATCH_MINUTES} minutes per round before re-reading \`pr_get\`.`
      : `- Wait on CI with a bound: wrap every watch in \`timeout ${LANDING_WATCH_MINUTES * 60}\` (\`timeout ${LANDING_WATCH_MINUTES * 60} gh pr checks <number> --watch\`); a watch that runs out counts as a round.`;
  const baseCheck = isLore
    ? `- Before fixing a red, check whether it is the base branch's by reproducing the failing step on the base. If the base fails the same check, the fault is the base's: file its fix as a quest that is ready to be taken (\`quest_create\`, no \`draft\`, priority high), naming this landing pull request, its last objective "once the check is green on the base, comment on the quests of every source of <landing pull request URL> that the base is fixed: Lore runs the held batch again once the fix merges". Then record the hold with \`landing_hold\` (the project, and the reason: the check and how the base fails it), and end the run. Lore holds the batch without counting this run or skipping any source, and runs it again once the base branch receives a merge.`
    : `- Before fixing a red, check whether it is the base branch's: read the latest run of the same workflow there (\`gh run list --branch <base> --workflow <workflow> --limit 1\`), or reproduce the failing step on the base. If the base fails the same check, the fault is the base's: file its fix as a quest that is ready to be taken (\`quest_create\`, no \`draft\`, priority high), naming this landing pull request, its last objective "once the check is green on the base, comment on the quests of every source of <landing pull request URL> that the base is fixed: Lore runs the held batch again once the fix merges". Then record the hold with \`landing_hold\` (the project, and the reason: the check, and the base's run that fails it), and end the run. Lore holds the batch without counting this run or skipping any source, and runs it again once the base branch receives a merge.`;
  const skipComment = isLore ? "`pr_comment`" : "`gh pr comment`";
  return `Land the pull requests of the Lore project "{{project}}" listed under "The batch" below: stack them onto the latest base branch in one landing pull request, on the branch \`${QuestLandingService.LANDING_BRANCH}\`, and turn it green. Lore merges it once it is green, and completes the quests the merge carries: this run merges nothing, turns on no auto-merge, closes no pull request and completes no quest.

## The branch

- Work on \`${QuestLandingService.LANDING_BRANCH}\`, never on the base branch, and never on a source's own branch. \`${QuestLandingService.LANDING_BRANCH}\` is never a source.
- If "The batch" names a landing pull request already open, this run resumes it: check out \`${QuestLandingService.LANDING_BRANCH}\` as it is on the remote and keep that pull request. Never open a second one.
- Otherwise start \`${QuestLandingService.LANDING_BRANCH}\` afresh from the latest base branch, whatever an earlier batch left on it, and push it with \`--force-with-lease\`.
- Read the repository's AGENTS.md (or CLAUDE.md): it names the local checks.

## Stacking the batch

1. Take the sources in the order listed. For each, put its commits onto \`${QuestLandingService.LANDING_BRANCH}\` (\`git fetch origin <head branch>\`, then cherry-pick or rebase its commits onto the branch), keeping one commit per quest as the source had them.
2. Resolve a conflict with the whole batch in view: two sources touching the same lines are often the same fix twice, or one built on the other.
3. Run the local checks that apply, and fix what the stacking broke in the commit it belongs to.
${openPr} Its body lists every source by its link, and names each epic as \`#E<n>\` and each loose quest as \`#Q<n>\`, so Lore attaches it to them. Past ${LANDING_REFERENCES} references, name the first ${LANDING_REFERENCES} and record it on the others with \`epic_pull_request_add\` or \`quest_pull_request_add\`: Lore reads no more than ${LANDING_REFERENCES} from one pull request.

## Turning it green

${watchChecks}
- A red check is fixed in the commit it belongs to, pushed with \`--force-with-lease\`, and ${isLore ? "checked again" : "watched again"}. At most ${LANDING_ROUNDS} rounds.
${baseCheck}

## Skipping a source

A source too hard to land in this run (a conflict, or a red whose fix is not plain from its log) is skipped, never forced:

1. Drop its commits from \`${QuestLandingService.LANDING_BRANCH}\` and push.
2. Write one comment on each of its quests with \`quest_comment_add\`: which pull request, why it was skipped, and what it would take. Add the tag \`${QUEST_NEEDS_ANSWER_TAG}\` to them with \`quest_update\`, keeping their other tags. A source with no quest gets the comment on the pull request instead (${skipComment}).
3. Record the skip with \`landing_skip\` (the project, the pull request's number, the reason). Lore leaves it out of the next batch until its branch moves.

Then land the rest. If every source is skipped, open no landing pull request, and say so in your reply: Lore ends the batch.

## The end

The run ends once the landing pull request's checks are green, or once ${LANDING_ROUNDS} rounds leave one red (then say which check, and what you tried). Leave the pull request open: Lore merges it under the project's policy, then comments on, closes and deletes the branch of every source it landed.

## Then report in your reply

- **The landing pull request**, its link, and whether its checks are green.
- **Landed**, one line per source: its pull request and its quests.
- **Skipped**, one line per source: its pull request and why. Omit the line when none was.

${foundWorkRule}`;
};

export const landPullRequestsPromptText = landPullRequestsPromptTextFor({});
