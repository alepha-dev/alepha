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
  const isGitHub = context.codeProvider === "github";
  const useLoreCi = isLore && Boolean(context.hasCiPipelines);
  const verifyBatch = useLoreCi
    ? `- Run Lore CI on \`${QuestLandingService.LANDING_BRANCH}\` inside this job's write slot: list enabled pipelines with \`ci_pipeline_list\`, invoke \`ci_run\` for each matching pipeline (with bounded \`waitSeconds <= 30\`), and poll \`ci_run_get\` / inspect failures with \`ci_job_logs\` (at most ${LANDING_WATCH_MINUTES} minutes per round) until all checks are green.`
    : isGitHub
      ? `- Push \`${QuestLandingService.LANDING_BRANCH}\` with \`--force-with-lease\` so remote GitHub Actions Verify runs on it, watch the run to completion (e.g. \`gh run list --branch ${QuestLandingService.LANDING_BRANCH} --limit 1\` and \`gh run watch <id>\`, or inspect failures with \`gh run view <id> --log-failed\`, at most ${LANDING_WATCH_MINUTES} minutes per round); if no remote CI workflow triggers, run \`alepha verify\` (or the verification command in AGENTS.md / CLAUDE.md).`
      : `- Run \`alepha verify\` when available (or the project's equivalent full verification suite named in AGENTS.md / CLAUDE.md) on \`${QuestLandingService.LANDING_BRANCH}\`.`;
  const baseCheck = `- Before fixing a red, check whether it is the base branch's by reproducing the failing step on the base branch. If the base fails the same check, the fault is the base's: file its fix as a quest that is ready to be taken (\`quest_create\`, no \`draft\`, priority high), naming this landing batch, its last objective "once the check is green on the base, comment on the held landing quests that the base is fixed so Lore runs the batch again". Then record the hold with \`landing_hold\` (the project, and the reason: the check and how the base fails it), and end the run.`;
  return `Land the \`landing\` branches of the Lore project "{{project}}" (Quest Flow — no pull request): stack the branches listed under "The batch" below (or all \`landing\` epics \`e/<n>\` and loose quests \`q/<id>\`) onto the latest base branch on \`${QuestLandingService.LANDING_BRANCH}\`, verify the stacked batch once, and fast-forward the base branch once green.

## The branch

- Work on \`${QuestLandingService.LANDING_BRANCH}\`, cut afresh from the latest base branch (\`git fetch origin\` then reset \`${QuestLandingService.LANDING_BRANCH}\` to \`origin/<base>\`), never directly on a source's own branch. \`${QuestLandingService.LANDING_BRANCH}\` is never a source.
- Read the repository's AGENTS.md (or CLAUDE.md): it names the project's verification command (\`alepha verify\` when available, or equivalent).

## Stacking the batch

1. Take the sources in the order listed (epics \`e/<n>\` and loose quests \`q/<id>\`, or any batch branches provided below). For each, put its commits onto \`${QuestLandingService.LANDING_BRANCH}\` (\`git fetch origin <branch>\`, then cherry-pick or rebase its commits onto \`${QuestLandingService.LANDING_BRANCH}\`), keeping one commit per quest as the source had them.
2. Resolve a conflict with the whole batch in view: two sources touching the same lines are often the same fix twice, or one built on the other.
3. Push \`${QuestLandingService.LANDING_BRANCH}\` with \`--force-with-lease\` if remote CI needs it, and verify the stacked batch once.

## Turning it green

${verifyBatch}
- A red check is fixed in the commit it belongs to, pushed with \`--force-with-lease\` if remote, and verified again. At most ${LANDING_ROUNDS} rounds.
${baseCheck}

## Skipping a source

A source too hard to land in this run (a non-trivial conflict, or a red whose fix is not plain from its log) is skipped, never forced:

1. Drop its commits from \`${QuestLandingService.LANDING_BRANCH}\`.
2. Write one comment on each of its quests with \`quest_comment_add\`: which branch, why it was skipped, and what it would take. Add the tag \`${QUEST_NEEDS_ANSWER_TAG}\` to them with \`quest_update\`, keeping their other tags.
3. Record the skip with \`landing_skip\` when applicable (the project, the source identifier, the reason).

Then land the rest. If every source is skipped, do not touch the base branch and say so in your reply.

## Merging and finishing

1. Once \`${QuestLandingService.LANDING_BRANCH}\` is green, fast-forward the base branch to \`${QuestLandingService.LANDING_BRANCH}\` and push the base branch (never create a merge commit).
2. Delete the landed source branches (\`e/<n>\`, \`q/<id>\`) on the remote and delete \`${QuestLandingService.LANDING_BRANCH}\`.
3. Record the commits the base branch received on their quests (\`quest_commit_add\`) and mark each landed quest/epic completed (\`quest_mark_landed\` or \`quest_complete\` as appropriate).
4. If ${LANDING_ROUNDS} rounds leave a check red, do not push the base branch; say which check failed and what you tried.

## Then report in your reply

- **Result**: whether the base branch was fast-forwarded and verified green, with the new HEAD SHA.
- **Landed**, one line per source: its branch (\`e/<n>\` / \`q/<id>\`) and its quests.
- **Skipped**, one line per source: its branch and why. Omit the line when none was.

${foundWorkRule}`;
};

export const landPullRequestsPromptText = landPullRequestsPromptTextFor({});
