import type { JobChildCardStep } from "@lore/core/web";

import type { CiChildRun } from "../../../../../../api/schemas/ciChildRunSchema.ts";

/**
 * Stable lookup key for a tool step inside a `Job` Agent Session stream.
 */
export const jobChildStepKey = (step: JobChildCardStep): string =>
  step.id ?? `${step.name}:${step.startedAt ?? ""}:${step.detail ?? ""}`;

/**
 * Whether a tool step invoked Lore's `ci_run` MCP tool (either plain `ci_run`
 * or prefixed by an MCP server namespace such as `mcp__lore__ci_run`).
 */
export const isCiRunToolStep = (name: string): boolean =>
  name === "ci_run" || name.endsWith("__ci_run") || name.endsWith(":ci_run");

/**
 * Matches child `kind: "ci"` runs to `ci_run` tool steps in the session stream:
 * 1. Exact run UUID, `#<runNumber>`, or `pipelineSlug` match in the step's
 *    result/summary/detail.
 * 2. Chronological positional pairing for remaining `ci_run` steps.
 * 3. Any runs without a matching `ci_run` step fall back to timestamp order.
 */
export const matchChildCiRuns = (
  runs: ReadonlyArray<CiChildRun>,
  toolSteps: ReadonlyArray<JobChildCardStep>,
): {
  byStepKey: Map<string, CiChildRun[]>;
  fallback: CiChildRun[];
} => {
  const byStepKey = new Map<string, CiChildRun[]>();
  const sortedRuns = [...runs].sort((a, b) =>
    a.createdAt.localeCompare(b.createdAt),
  );
  if (sortedRuns.length === 0) {
    return { byStepKey, fallback: [] };
  }

  const ciSteps = toolSteps.filter((step) => isCiRunToolStep(step.name));
  const assignedRunIds = new Set<string>();
  const pairedStepKeys = new Set<string>();

  const attach = (step: JobChildCardStep, run: CiChildRun) => {
    const key = jobChildStepKey(step);
    const list = byStepKey.get(key) ?? [];
    list.push(run);
    byStepKey.set(key, list);
    assignedRunIds.add(run.id);
    pairedStepKeys.add(key);
  };

  // Pass 1: explicit match by run UUID or `#<runNumber>` in result/summary/detail.
  for (const step of ciSteps) {
    const haystack = [step.detail, step.summary, step.result]
      .filter(Boolean)
      .join("\n");
    if (!haystack) continue;
    const matched = sortedRuns.find((run) => {
      if (assignedRunIds.has(run.id)) return false;
      if (haystack.includes(run.id)) return true;
      const hashRe = new RegExp(`(?:^|[^0-9#])#${run.runNumber}(?![0-9])`);
      const jsonRe = new RegExp(
        `"runNumber"\\s*:\\s*${run.runNumber}(?![0-9])`,
      );
      return hashRe.test(haystack) || jsonRe.test(haystack);
    });
    if (matched) {
      attach(step, matched);
    }
  }

  // Pass 2: match by pipelineSlug in detail/summary/result.
  for (const step of ciSteps) {
    const key = jobChildStepKey(step);
    if (pairedStepKeys.has(key)) continue;
    const haystack = [step.detail, step.summary, step.result]
      .filter(Boolean)
      .join("\n");
    if (!haystack) continue;
    const matched = sortedRuns.find(
      (run) =>
        !assignedRunIds.has(run.id) && haystack.includes(run.pipelineSlug),
    );
    if (matched) {
      attach(step, matched);
    }
  }

  // Pass 3: pair remaining `ci_run` steps with remaining runs chronologically.
  const remainingSteps = ciSteps.filter(
    (step) => !pairedStepKeys.has(jobChildStepKey(step)),
  );
  const remainingRuns = sortedRuns.filter((run) => !assignedRunIds.has(run.id));
  const pairCount = Math.min(remainingSteps.length, remainingRuns.length);
  for (let i = 0; i < pairCount; i += 1) {
    attach(remainingSteps[i]!, remainingRuns[i]!);
  }

  const fallback = sortedRuns.filter((run) => !assignedRunIds.has(run.id));
  return { byStepKey, fallback };
};
