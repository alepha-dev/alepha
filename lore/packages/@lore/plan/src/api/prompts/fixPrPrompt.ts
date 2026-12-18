import type { CodeProvider } from "@lore/core/schemas";

import { QUEST_NEEDS_ANSWER_TAG } from "../schemas/questPresets.ts";
import { foundWorkRule } from "./foundWorkRule.ts";
import { LANDING_ROUNDS, LANDING_WATCH_MINUTES } from "./landingRule.ts";

/**
 * `fix-pr` (#Q5545, #Q5570): repair a conflicting, failing, or landing-skipped
 * pull request directly on its head branch without blocking the `lore/land`
 * queue.
 *
 * `PlanPrompts.prepareFixPr` resolves the pull request row, refuses closed,
 * fork, non-default-base, landing, busy, and (when the installation lacks
 * `workflows: "write"`) workflow-modifying pull requests upfront, checks out
 * `pr.headRef` natively, and appends PR context (branches, mergeable state,
 * failing checks, and any recorded `landing_skip` reason).
 *
 * ⚠️ English, never localized: its words name the tools it calls. No
 * secret ever goes in: it leaves Lore on a clipboard or in a job.
 */
export const fixPrPromptTextFor = (context: {
  codeProvider?: CodeProvider;
  hasCiPipelines?: boolean;
}): string => {
  const isLore = context.codeProvider === "lore";
  const useLoreCi = isLore && Boolean(context.hasCiPipelines);
  const inspectStep = isLore
    ? "1. Read the pull request's state, commit statuses, review comments, and diff with `pr_get` (`number: {{pullRequest.number}}`, `diff: true`)."
    : "1. Read the pull request's state, checks, review comments, and diff: `gh pr view {{pullRequest.number}} --comments`, `gh pr checks {{pullRequest.number}}`, and `gh pr diff {{pullRequest.number}}`.";
  const watchSteps = useLoreCi
    ? `2. Run Lore CI on the pushed head branch inside this job's write slot: list enabled \`pull_request\` pipelines with \`ci_pipeline_list\`, invoke \`ci_run\` for each matching pipeline (with bounded \`waitSeconds <= 30\`), and poll \`ci_run_get\` (at most ${LANDING_WATCH_MINUTES} minutes per round) until complete.
3. If a CI job fails, read its logs with \`ci_job_logs\`. Before fixing, verify whether the failure is pre-existing on the base branch by reproducing the failing step on the base branch:
   - If the base branch fails the same check, file a high-priority loose quest (\`quest_create\`, without \`draft\`) for the base fix if none is open yet, comment on the linked quests naming the pull request and the base-fix quest, and stop.
   - Otherwise fix it in the commit it belongs to, re-run the targeted local check, push with \`--force-with-lease\`, and run \`ci_run\` again. At most ${LANDING_ROUNDS} rounds.`
    : isLore
      ? `2. Check commit statuses with \`pr_get\` (\`number: {{pullRequest.number}}\`): when no statuses are reported (\`checks: "none"\`), your local checks are the verification and Lore's lander picks up the new head SHA; when statuses are pending, wait with a bound of at most ${LANDING_WATCH_MINUTES} minutes per round before re-reading \`pr_get\`.
3. If a check is red, verify whether the failure is pre-existing on the base branch by reproducing the failing step on the base branch:
   - If the base branch fails the same check, file a high-priority loose quest (\`quest_create\`, without \`draft\`) for the base fix if none is open yet, comment on the linked quests naming the pull request and the base-fix quest, and stop.
   - Otherwise fix it in the commit it belongs to, re-run the targeted local check, push with \`--force-with-lease\`, and check again with \`pr_get\`. At most ${LANDING_ROUNDS} rounds.`
      : `2. Watch CI with a bound: \`timeout ${LANDING_WATCH_MINUTES * 60} gh pr checks {{pullRequest.number}} --watch\` (a watch that times out counts as a round).
3. If a check is red, read its logs (\`gh run view <run-id> --log-failed\`). Before fixing, verify whether the failure is pre-existing on the base branch (\`gh run list --branch <baseRef> --workflow <workflow> --limit 1\` or reproduce the failing step on the base branch):
   - If the base branch fails the same check, file a high-priority loose quest (\`quest_create\`, without \`draft\`) for the base fix if none is open yet, comment on the linked quests naming the pull request and the base-fix quest, and stop.
   - Otherwise fix it in the commit it belongs to, re-run the targeted local check, push with \`--force-with-lease\`, and watch again. At most ${LANDING_ROUNDS} CI rounds.`;
  const fallbackComment = isLore
    ? "`pr_comment` (`number: {{pullRequest.number}}`)"
    : "`gh pr comment {{pullRequest.number}}`";
  return `Fix {{pullRequest.title}} of the Lore project "{{project}}": {{pullRequest.url}}

You are repairing an existing pull request on its own branch so it rebases cleanly onto its base branch and passes CI. Lore's lander will pick up the new head SHA and merge it automatically once green: never merge it, never turn on auto-merge, never close it, and never open a second pull request.

## Inspect first

${inspectStep}
2. Read the repository's agent instructions (\`AGENTS.md\` or \`CLAUDE.md\`) for its conventions and local checks.
3. Read any linked epics (\`#E<n>\`) and quests (\`#Q<n>\`) named in the pull request title, body, or commits (\`epic_get\`, \`quest_get\`), paying close attention to any landing-skip comments and \`${QUEST_NEEDS_ANSWER_TAG}\` tags explaining why it was skipped or what failed.
4. Read the "Pull request context" section appended below for the exact \`headRef → baseRef\`, mergeable state, failing check names, and any recorded \`landing_skip\` reason.

## Rebase and repair

1. Stay on the pull request's head branch: never switch to a new branch and never merge the base branch into this branch (a merge commit breaks one-commit-per-quest history).
2. Fetch and rebase onto the latest base branch (\`git fetch origin <baseRef>\`, then \`git rebase origin/<baseRef>\`).
   - Preserve the per-quest commit structure (one commit per quest); fold each conflict resolution or fix into the commit of the quest it belongs to.
   - Never drop recent fixes, migrations, or refactors that landed on the base branch since this branch diverged: inspect incoming base changes with \`git log\` / \`git show\` whenever a conflict is non-trivial.
3. Diagnose and fix every failing check or review issue on the branch, keeping each fix inside the commit it belongs to (interactive rebase / \`git commit --fixup\` + autosquash).
4. Run the repository's static checks locally (\`typecheck\`, \`lint\`, \`check:migrations\`, \`check:docs\`, \`check:conventions\`, \`check:i18n\`, or the equivalents named in \`AGENTS.md\`) plus **targeted** unit and E2E specs covering the affected packages and failing checks. Let sharded CI run the full suite once targeted local checks are green.
5. If a fix changes a screen a user sees and \`playwright-cli\` is on the host (\`command -v playwright-cli\`), check the affected screen in light and dark mode on a local build before pushing, then stop the app.

## Push and watch CI

1. Push to the pull request's head branch with \`git push --force-with-lease\`.
${watchSteps}

## Update Lore and finish

- **Never \`quest_accept\` and never \`quest_complete\`**: linked quests stay \`landing\` throughout. Pushing the new head SHA is what makes the pull request ready for Lore's lander again.
- Once pushed and green: remove the \`${QUEST_NEEDS_ANSWER_TAG}\` tag from every linked quest that carries it (\`quest_update\`, keeping its other tags) and post a short comment (\`quest_comment_add\`) summarizing what was rebased and fixed.
- If the fix needs a decision that belongs to the owner, or if a check remains red after ${LANDING_ROUNDS} rounds, keep or add \`${QUEST_NEEDS_ANSWER_TAG}\` on the linked quests with a comment naming the pull request, the failing check or blocker, what you tried, and what it would take. If no quest is linked, comment on the pull request (${fallbackComment}).

## Then report in your reply

- **Pull request**: link, head SHA pushed, and whether CI checks are green.
- **What changed**: rebase summary and fixes folded into commits.
- **Linked quests**: which quests had \`${QUEST_NEEDS_ANSWER_TAG}\` cleared or left open, if any.

${foundWorkRule}`;
};

export const fixPrPromptText = fixPrPromptTextFor({});
