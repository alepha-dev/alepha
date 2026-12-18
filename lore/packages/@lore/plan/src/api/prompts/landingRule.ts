import type { CodeProvider } from "@lore/core/schemas";

import { QUEST_NEEDS_ANSWER_TAG } from "../schemas/questPresets.ts";

/**
 * How many times a run fixes a red CI before it leaves the pull request for
 * the owner; the landing job's rounds too (#Q5100).
 */
export const LANDING_ROUNDS = 3;

/**
 * How long one wait on a pull request's checks may block, in minutes. An
 * unbounded `gh pr checks --watch` kept a run of MCS waiting for hours
 * (job 7cf2e29d, 2026-12-10).
 */
export const LANDING_WATCH_MINUTES = 20;

/**
 * What a job does with its pull request (#Q4689, since #Q5102): it never
 * merges it. Lore lands the project's job pull requests (a landing job
 * stacks the ready ones and Lore merges once green, #Q5101), so a run
 * opens its pull request, waits on its own CI with a bound, fixes a red
 * that is its own, and ends. It never merges, never turns on auto-merge,
 * and never rebases for another pull request: conflicts between job pull
 * requests are the landing job's, with the whole batch in view.
 *
 * A run is one-shot: the only pull request it leaves red is one whose CI it
 * could not turn green, written down where the owner looks. A red the base
 * branch shares is the base's fault (#Q4790): its fix is filed as a ready
 * quest that ends by asking Lore to land the held pull request (Land the
 * PR), so fixing the base cannot leave it forgotten.
 *
 * - `base`: the branch it lands on (`main`, or "the default branch");
 * - `quests`: the quests a stuck pull request is written on. Absent (a run
 *   that works no quest), the run files a quest for it;
 * - `indent`: the spaces that nest the rule's bullets under a numbered step;
 * - `codeProvider`: when `"lore"`, uses `pr_get` instead of `gh` (#Q5444).
 */
export const landingRule = (input: {
  base: string;
  quests?: string;
  indent?: string;
  codeProvider?: CodeProvider;
  hasCiPipelines?: boolean;
}): string => {
  const indent = input.indent ?? "";
  const isLore = input.codeProvider === "lore";
  const useLoreCi = isLore && Boolean(input.hasCiPipelines);
  const stuck = input.quests
    ? `write one comment on ${input.quests} with \`quest_comment_add\`: the pull request, the check that stays red, what you tried and what it would take. Add the tag \`${QUEST_NEEDS_ANSWER_TAG}\` to them with \`quest_update\`, keeping their other tags, so the owner finds it.`
    : `file one quest with \`quest_create\`, tagged \`${QUEST_NEEDS_ANSWER_TAG}\` so the owner finds it: the pull request, the check that stays red, what you tried and what it would take.`;
  const watchBullet = useLoreCi
    ? `- Run Lore CI on your pushed branch inside this job's write slot: list enabled \`pull_request\` pipelines with \`ci_pipeline_list\`, invoke \`ci_run\` for each matching pipeline (with bounded \`waitSeconds <= 30\`), and poll \`ci_run_get\` / inspect failures with \`ci_job_logs\` (at most ${LANDING_WATCH_MINUTES} minutes per round) until all checks reported on \`pr_get\` are green.`
    : isLore
      ? `- Check commit statuses on the pull request with \`pr_get\`: when no statuses are reported (\`checks: "none"\`), your local checks are the verification and Lore lands it once ready; when statuses are pending, wait with a bound of at most ${LANDING_WATCH_MINUTES} minutes per round before re-reading \`pr_get\`.`
      : `- Wait on its CI with a bound: wrap every watch in \`timeout ${LANDING_WATCH_MINUTES * 60}\` (\`timeout ${LANDING_WATCH_MINUTES * 60} gh pr checks <number> --watch\`), and a watch that runs out counts as a round.`;
  const baseCheckBullet = isLore
    ? `- Before you write that, check whether the red is yours by reproducing the failing step on ${input.base}. If ${input.base} fails the same check, the fault is ${input.base}'s and this pull request waits on its fix: file that fix as a quest that is ready to be taken (\`quest_create\`, no \`draft\`, priority high), its description naming this pull request, and its last objective "once the check is green on ${input.base}, comment on the quests of <pull request URL> that ${input.base} is fixed: Lore lands it with its next batch, and a member asks Land the PR on it if the landing job skipped it". Name that quest in the comment above, so whoever fixes ${input.base} frees what it held.`
    : `- Before you write that, check whether the red is yours: read the latest run of the same workflow on ${input.base} (\`gh run list --branch ${input.base} --workflow <workflow> --limit 1\`), or reproduce the failing step on ${input.base}. If ${input.base} fails the same check, the fault is ${input.base}'s and this pull request waits on its fix: file that fix as a quest that is ready to be taken (\`quest_create\`, no \`draft\`, priority high), its description naming this pull request, and its last objective "once the check is green on ${input.base}, comment on the quests of <pull request URL> that ${input.base} is fixed: Lore lands it with its next batch, and a member asks Land the PR on it if the landing job skipped it". Name that quest in the comment above, so whoever fixes ${input.base} frees what it held.`;
  return [
    "leave the merge to Lore, which lands the project's job pull requests:",
    "",
    `- Never merge the pull request${isLore ? " (`pr_merge` is refused for agent jobs)" : ""}, never turn on auto-merge, and never rebase it for another pull request. Lore stacks the ready job pull requests onto the latest ${input.base}, resolves their conflicts with all of them in view, and merges once green. A conflict with ${input.base} is not yours to resolve in this run.`,
    watchBullet,
    `- If a check is red, fix it in the commit it belongs to, push with \`--force-with-lease\`, and ${isLore ? "check again" : "watch again"}. At most ${LANDING_ROUNDS} rounds. A red whose cause is not plain from its log (a dependency's behaviour, a tool this host lacks) is not hunted down in this run: it is what the next step writes down.`,
    `- Only a CI still red after those rounds is left for the owner. Then ${stuck} Never end on "the pull request waits for review": nobody answers this run's reply.`,
    baseCheckBullet,
  ]
    .map((line, i) => (i === 0 || line === "" ? line : `${indent}${line}`))
    .join("\n");
};
