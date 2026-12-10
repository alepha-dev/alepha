import { QUEST_NEEDS_ANSWER_TAG } from "../schemas/questPresets.ts";

/**
 * How many times a run rebases a pull request that conflicts with its base
 * branch, or fixes a red CI, before it leaves the pull request open.
 */
export const LANDING_ROUNDS = 3;

/**
 * How long one wait on a pull request's checks may block, in minutes. An
 * unbounded `gh pr checks --watch` kept a run of MCS waiting for hours
 * (job 7cf2e29d, 2026-12-10).
 */
export const LANDING_WATCH_MINUTES = 20;

/**
 * How a job's pull request lands (#Q4689): auto-merge first, and when the
 * repository refuses it (a private repository on GitHub Free does), the run
 * watches the checks and rebase-merges the pull request itself. A run is
 * one-shot: "the pull request waits for review" has no reader, so the only
 * pull request a run leaves open is one whose CI it could not turn green,
 * and that one is written down where the owner looks. A red the base
 * branch shares is the base's fault (#Q4790): its fix is filed as a ready
 * quest that ends by landing the held pull request, so fixing the base
 * cannot leave it open and forgotten.
 *
 * - `base`: the branch it lands on (`main`, or "the default branch");
 * - `quests`: the quests a stuck pull request is written on. Absent (a run
 *   that works no quest), the run files a quest for it;
 * - `indent`: the spaces that nest the rule's bullets under a numbered step.
 */
export const landingRule = (input: {
  base: string;
  quests?: string;
  indent?: string;
}): string => {
  const indent = input.indent ?? "";
  const stuck = input.quests
    ? `write one comment on ${input.quests} with \`quest_comment_add\`: the pull request, the check that stays red, what you tried and what it would take. Add the tag \`${QUEST_NEEDS_ANSWER_TAG}\` to them with \`quest_update\`, keeping their other tags, so the owner finds it.`
    : `file one quest with \`quest_create\`, tagged \`${QUEST_NEEDS_ANSWER_TAG}\` so the owner finds it: the pull request, the check that stays red, what you tried and what it would take.`;
  return [
    "land it as a rebase merge, in this run:",
    "",
    `- Turn on auto-merge (\`gh pr merge <number> --auto --rebase\`): the pull request then lands on its own once CI is green.`,
    `- Then read what GitHub did (\`gh pr view <number> --json state,autoMergeRequest\`), never what the command printed: a repository that requires no check merges at once, red or running checks included. A pull request that merged with a check red or still running is not fixed on its branch: file the red as a quest that is ready to be taken (\`quest_create\`, no \`draft\`, priority high), naming the pull request, the check and what fails, and end the run.`,
    `- Wait on CI with a bound: wrap every watch in \`timeout ${LANDING_WATCH_MINUTES * 60}\` (\`timeout ${LANDING_WATCH_MINUTES * 60} gh pr checks <number> --watch\`), and a watch that runs out counts as a round.`,
    `- If the repository refuses auto-merge (it is off in its settings, or its plan has none), merge it yourself: \`gh pr checks <number> --watch\`, then \`gh pr merge <number> --rebase\` once every check is green and GitHub reports it mergeable. Never merge it while a check is red or still running, and never push to ${input.base}.`,
    `- If it conflicts with ${input.base}, rebase the branch onto the latest ${input.base}, push with \`--force-with-lease\`, and watch the checks again. If a check is red, fix it in the commit it belongs to, push, and watch again. At most ${LANDING_ROUNDS} rounds of either. A red whose cause is not plain from its log (a dependency's behaviour, a tool this host lacks) is not hunted down in this run: it is the quest the next step files.`,
    `- Only a CI still red after those rounds leaves the pull request open. Then ${stuck} Never end on "the pull request waits for review": nobody answers this run's reply.`,
    `- Before you write that, check whether the red is yours: read the latest run of the same workflow on ${input.base} (\`gh run list --branch ${input.base} --workflow <workflow> --limit 1\`), or reproduce the failing step on ${input.base}. If ${input.base} fails the same check, the fault is ${input.base}'s and this pull request waits on its fix: file that fix as a quest that is ready to be taken (\`quest_create\`, no \`draft\`, priority high), its description naming this pull request, and its last objective "land <pull request URL>: rebase it onto the latest ${input.base} once the check is green there, and merge it". Name that quest in the comment above, so whoever fixes ${input.base} lands what it held.`,
  ]
    .map((line, i) => (i === 0 || line === "" ? line : `${indent}${line}`))
    .join("\n");
};
