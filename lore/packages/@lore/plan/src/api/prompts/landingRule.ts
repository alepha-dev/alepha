import type { CodeProvider } from "@lore/core/schemas";

import { QUEST_NEEDS_ANSWER_TAG } from "../schemas/questPresets.ts";
import { verifyShort, verifyWords } from "./verifyWords.ts";

/**
 * How many times a run fixes a red CI before it leaves the pull request for
 * the owner; the landing job's rounds too (#Q5100).
 */
export const LANDING_ROUNDS = 3;

/**
 * How long one wait on a pull request's checks may block, in minutes. An
 * unbounded `gh pr checks --watch` kept a downstream project's run waiting
 * for hours (job 7cf2e29d, 2026-12-10).
 */
export const LANDING_WATCH_MINUTES = 20;

/**
 * What a job does with its branch in Quest Flow: it never pushes directly to
 * the base branch and never merges it. Lore's landing run stacks ready
 * `landing` branches (`q/<id>`, `e/<n>`) onto `lore/land`,
 * verifies the batch once, and fast-forwards the base branch once green.
 *
 * - `base`: the branch it lands on (`main`, or "the default branch");
 * - `quests`: the quests a stuck branch is written on. Absent (a run that
 *   works no quest), the run files a quest for it;
 * - `indent`: the spaces that nest the rule's bullets under a numbered step;
 * - `codeProvider`: when `"lore"` with enabled CI pipelines, also names Lore CI.
 */
export const landingRule = (input: {
  base: string;
  quests?: string;
  indent?: string;
  codeProvider?: CodeProvider;
  hasCiPipelines?: boolean;
  verifyCommand?: string;
}): string => {
  const indent = input.indent ?? "";
  const isLore = input.codeProvider === "lore";
  const useLoreCi = isLore && Boolean(input.hasCiPipelines);
  const stuck = input.quests
    ? `write one comment on ${input.quests} with \`quest_comment_add\`: the branch, the check that stays red, what you tried and what it would take. Add the tag \`${QUEST_NEEDS_ANSWER_TAG}\` to them with \`quest_update\`, keeping their other tags, so the owner finds it.`
    : `file one quest with \`quest_create\`, tagged \`${QUEST_NEEDS_ANSWER_TAG}\` so the owner finds it: the branch, the check that stays red, what you tried and what it would take.`;
  const verifyBullet = useLoreCi
    ? `- Your local ${verifyShort(input)} is the pre-push gate. When you also need Lore CI feedback on the pushed branch, list enabled pipelines with \`ci_pipeline_list\`, invoke \`ci_run\` (with bounded \`waitSeconds <= 30\`), and poll \`ci_run_get\` / inspect failures with \`ci_job_logs\` (at most ${LANDING_WATCH_MINUTES} minutes per round).`
    : `- Verify locally with ${verifyWords(input)} before pushing: do not open a pull request, and do not wait on remote CI after pushing. Lore's landing run verifies the stacked batch on \`lore/land\` before moving ${input.base}.${isLore && input.verifyCommand ? " On demand, `ci_run` of pipeline `verify` runs the same check on Lore CI against your branch." : ""}`;
  // The landing stack is where a skipped end-to-end spec turns red, for every
  // branch in it (#Q5912).
  const gateBullet = `- A faster variant of that command, one that leaves out the build or the end-to-end suite, is for the work in progress, never the last check before a push. When the full command cannot run on this host, run by name the end-to-end specs that cover what the change touches, and say ${input.quests ? `on ${input.quests} (\`quest_comment_add\`)` : "in your reply"} which ones ran and which did not.`;
  const baseCheckBullet = `- If a local check fails and you suspect ${input.base} is already broken, verify by reproducing the failing step on ${input.base}. If ${input.base} fails the same check, the fault is ${input.base}'s and this branch waits on its fix: file that fix as a quest that is ready to be taken (\`quest_create\`, no \`draft\`, priority high), its description naming this branch, and its last objective "once the check is green on ${input.base}, comment on the quests of <branch> that ${input.base} is fixed so Lore lands it in the next batch". Name that quest in the comment above.`;
  return [
    "leave the merge to Lore's landing run (Quest Flow — no pull request):",
    "",
    `- Never push directly to ${input.base}, never merge ${input.base} into your branch, never open a pull request, and never rebase for another quest's branch. Lore's landing run stacks all \`landing\` branches onto the latest ${input.base} in \`lore/land\`, resolves conflicts with the whole batch in view, verifies once, and fast-forwards ${input.base}.`,
    verifyBullet,
    gateBullet,
    `- If a check is red, fix it in the commit it belongs to, push with \`--force-with-lease\`, and re-verify. At most ${LANDING_ROUNDS} rounds. A red whose cause is not plain from its log (a dependency's behaviour, a tool this host lacks) is not hunted down in this run: it is what the next step writes down.`,
    `- Only a check still red after those rounds is left for the owner. Then ${stuck} Never end on "waiting for review": nobody answers this run's reply.`,
    baseCheckBullet,
  ]
    .map((line, i) => (i === 0 || line === "" ? line : `${indent}${line}`))
    .join("\n");
};
