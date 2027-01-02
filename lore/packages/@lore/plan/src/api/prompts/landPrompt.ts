import type { CodeProvider } from "@lore/core/schemas";

import { QUEST_NEEDS_ANSWER_TAG } from "../schemas/questPresets.ts";
import { QuestLandingService } from "../services/QuestLandingService.ts";
import { foundWorkRule } from "./foundWorkRule.ts";
import { LANDING_ROUNDS, LANDING_WATCH_MINUTES } from "./landingRule.ts";
import { verifyShort, verifyWords } from "./verifyWords.ts";

/**
 * `land` (#Q5100, epic #E211; `land-pull-requests` until #Q5776; Quest Flow
 * only since #E246): one run lands one project's waiting branches. It stacks
 * the landing branches (`e/<n>`, `q/<id>`, or whatever branch a quest was
 * recorded on, #Q5815) onto the latest base on `lore/land`, one commit per
 * quest the batch lists, drops a quest's commit too hard to land along with
 * the later commits that need it while landing the rest of its branch
 * (#Q5817), verifies the stack once and fast-forwards the base branch. The completion of the quests is the server's push hook:
 * the run completes nothing.
 *
 * Never started by a trigger of its own: the Lander starts it. The branches
 * are appended by `PlanPrompts.prepareLand`.
 *
 * ⚠️ English, never localized: its words name the tools it calls. No
 * secret ever goes in: it leaves Lore on a clipboard or in a job.
 */
export const landPromptTextFor = (context: {
  codeProvider?: CodeProvider;
  hasCiPipelines?: boolean;
  verifyCommand?: string;
  verifyMinutes?: number;
}): string => {
  const isLore = context.codeProvider === "lore";
  const isGitHub = context.codeProvider === "github";
  const builtinVerify = isLore && Boolean(context.verifyCommand);
  const useLoreCi =
    isLore && (Boolean(context.hasCiPipelines) || builtinVerify);
  // Verify jobs say how long they may take (#Q6588): a landing run that stopped
  // watching before them would give up on a check still running.
  const watchMinutes = Math.max(
    LANDING_WATCH_MINUTES,
    context.verifyMinutes ?? 0,
  );
  const verifyBatch = builtinVerify
    ? `- Push \`${QuestLandingService.LANDING_BRANCH}\` with \`--force-with-lease\`: every push of it runs Lore's built-in \`verify\` check (${verifyWords(context)}, after \`lore.json\`'s \`setup\`) on Lore CI. Wait for it with \`ci_run\` of pipeline \`verify\` on \`${QuestLandingService.LANDING_BRANCH}\` (bounded \`waitSeconds <= 30\`, it adopts the run the push started), and poll \`ci_run_get\` / inspect failures with \`ci_job_logs\` (at most ${watchMinutes} minutes per round) until it is green.${context.hasCiPipelines ? ` Run the project's other enabled pipelines the same way (\`ci_pipeline_list\`, \`ci_run\`).` : ""}
- Lore refuses a push of the base branch whose tip has no passing \`verify\` status: fast-forward only to the very commit \`verify\` passed on, never past a red or missing one.`
    : useLoreCi
      ? `- Run Lore CI on \`${QuestLandingService.LANDING_BRANCH}\` inside this job's write slot: list enabled pipelines with \`ci_pipeline_list\`, invoke \`ci_run\` for each matching pipeline (with bounded \`waitSeconds <= 30\`), and poll \`ci_run_get\` / inspect failures with \`ci_job_logs\` (at most ${watchMinutes} minutes per round) until all checks are green.`
      : isGitHub
        ? `- Push \`${QuestLandingService.LANDING_BRANCH}\` with \`--force-with-lease\` so remote GitHub Actions Verify runs on it, watch the run to completion (e.g. \`gh run list --branch ${QuestLandingService.LANDING_BRANCH} --limit 1\` and \`gh run watch <id>\`, or inspect failures with \`gh run view <id> --log-failed\`, at most ${watchMinutes} minutes per round); if no remote CI workflow triggers, run ${verifyWords(context)}.`
        : `- Run ${verifyWords(context)} on \`${QuestLandingService.LANDING_BRANCH}\`.`;
  const baseCheck = `- Before fixing a red, check whether it is the base branch's by reproducing the failing step on the base branch. If the base fails the same check, the fault is the base's: file its fix as a quest that is ready to be taken (\`quest_create\`, no \`draft\`, priority high), naming this landing batch, its last objective "once the check is green on the base, comment on the held landing quests that the base is fixed so Lore runs the batch again". Then end the run without touching the base branch: the branches stay \`landing\`, and a later landing run takes them again once the base is fixed.`;
  return `Land the \`landing\` branches of the Lore project "{{project}}" (Quest Flow, no pull request): stack the branches listed under "The batch" below (each a branch and the \`landing\` quests worked on it: an epic's \`e/<n>\`, a loose quest's \`q/<id>\`, or a run's branch holding several quests) onto the latest base branch on \`${QuestLandingService.LANDING_BRANCH}\`, verify the stacked batch once, and fast-forward the base branch once green.

## The branch

- Work on \`${QuestLandingService.LANDING_BRANCH}\`, cut afresh from the latest base branch (\`git fetch origin\`, \`git cherry-pick --abort\` if one is in progress, then \`git reset --hard origin/<base>\` and \`git clean -fd\` on \`${QuestLandingService.LANDING_BRANCH}\`), never directly on a source's own branch. \`${QuestLandingService.LANDING_BRANCH}\` is never a source.
- The worktree may be the one an earlier landing run kept, with its commits and changes as it left them: the reset discards them, and the stacking below redoes them from the sources' branches.
- Keep HEAD on \`${QuestLandingService.LANDING_BRANCH}\` for the whole run, so a run that stops half-way leaves a worktree the next one can take over: stack with \`git cherry-pick\`, never \`git rebase\` (which detaches HEAD), never check out another branch here, and push the base branch from it (\`git push origin ${QuestLandingService.LANDING_BRANCH}:<base>\`).
- Read the repository's AGENTS.md (or CLAUDE.md): it names the project's verification command (${verifyShort(context)}).

## Stacking the batch

1. Take the sources in the order listed: each is a branch and the quests worked on it, whatever the branch's name. For each, \`git fetch origin <branch>\` and cherry-pick onto \`${QuestLandingService.LANDING_BRANCH}\`, in the branch's order, **only the commits of the quests listed for it**, one commit per quest as the source had them. A commit naming a quest that is not listed (one an earlier batch already landed, or one the run has not finished) is not stacked: the branch is kept as it is, so it may still hold them.
   A quest whose branch the remote does not have, or has with no commit of that quest, was pushed to another branch or changed nothing in the repository: read the commits recorded on it with \`quest_get\`, fetch every branch (\`git fetch origin\`), and cherry-pick each recorded commit the base branch lacks. With no recorded commit the remote holds, drop it as below, naming the branch and saying that a member marks the quest landed if it had nothing to land.
2. Resolve a conflict with the whole batch in view: two sources touching the same lines are often the same fix twice, or one built on the other. A quest's commit whose conflict is beyond a plain resolution is dropped (below), and the rest of its branch is stacked without it.
3. Push \`${QuestLandingService.LANDING_BRANCH}\` with \`--force-with-lease\` if remote CI needs it, and verify the stacked batch once.

## Turning it green

${verifyBatch}
- Never end your turn while a verification or a CI run is still running: wait for its result in this run, polling it at most ${watchMinutes} minutes per round. A run that ends "waiting for the checks" pushes nothing, lands nothing, and leaves its batch for nobody.
- A red check is fixed in the commit it belongs to, pushed with \`--force-with-lease\` if remote, and verified again. At most ${LANDING_ROUNDS} rounds.
${baseCheck}

## Dropping a quest

Work quest by quest, never source by source: one quest too hard to land never holds back the others of its branch. A quest's commit too hard to land in this run (a conflict beyond a plain resolution, or a red whose fix is not plain from its log) is dropped, never forced:

1. Drop its commit from \`${QuestLandingService.LANDING_BRANCH}\`, and with it the later commits of the same branch that need it: a cherry-pick that no longer applies without it, or a red the missing commit causes. Keep every other commit of the branch.
2. Write one comment on each dropped quest with \`quest_comment_add\`: which branch and commit, why it was dropped, and what it would take. A quest dropped because it needs another names that quest (\`needs #Q<id>\`), so the fix of that one clears it too. Add the tag \`${QUEST_NEEDS_ANSWER_TAG}\` to it with \`quest_update\`, keeping its other tags.
3. Never rewrite, rebase or push the source branch: it stays on the remote as it is, so a later fix finds the dropped commits there. An epic stays \`landing\` while any of its quests is.

Then land the rest. If every quest is dropped, do not touch the base branch and say so in your reply.

## Merging and finishing

1. Once \`${QuestLandingService.LANDING_BRANCH}\` is green, fast-forward the base branch to \`${QuestLandingService.LANDING_BRANCH}\` and push the base branch (never create a merge commit).
2. Delete on the remote each source branch whose quests all landed (every quest listed for it, and no commit of a quest left out of this batch on it), and delete \`${QuestLandingService.LANDING_BRANCH}\`. A branch with a dropped quest, or with commits of quests not in this batch, is kept.
3. Do not call \`quest_mark_landed\` (refused to agent jobs): pushing the base branch automatically records the commits and completes the landed quests and epics.
4. If ${LANDING_ROUNDS} rounds leave a check red, do not push the base branch; say which check failed and what you tried.

## Then report in your reply

- **Result**: whether the base branch was fast-forwarded and verified green, with the new HEAD SHA.
- **Landed**, one line per quest: the quest and its branch.
- **Dropped**, one line per quest: the quest, its branch and why (or the dropped quest it needs). Omit the line when none was.
- **Branches deleted** and **branches kept**, each with why it was kept.

${foundWorkRule}`;
};

export const landPromptText = landPromptTextFor({});
