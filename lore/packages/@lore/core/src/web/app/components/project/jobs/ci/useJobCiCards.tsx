import { useMemo } from "react";

import type { JobCiRun } from "../../../../../../api/schemas/jobCiRunSchema.ts";
import type {
  JobChildCardContext,
  JobChildCardRenderer,
} from "../../../../registries/JobChildCardRegistry.ts";
import JobCiCard from "./JobCiCard.tsx";
import { JobCiMatch } from "./JobCiMatch.ts";
import { useJobCiRuns } from "./useJobCiRuns.ts";

/**
 * `JobChildCardRegistry` entry of the CI runs a job starts (#E266), whatever
 * the CI: each under the step that started it, one no step is known for at
 * the end.
 */
export const useJobCiCards = (
  context: JobChildCardContext,
): JobChildCardRenderer => {
  const starters = context.toolSteps.filter((step) => JobCiMatch.ciOf(step));
  const runs = useJobCiRuns({
    projectId: context.projectId,
    hostJobIds: context.hostJobIds,
    since: starters
      .map((step) => `${JobCiMatch.keyOf(step)}:${step.state}`)
      .join(" "),
    starting:
      context.running && starters.some((step) => step.state === "running"),
  });
  const matched = useMemo(
    () => JobCiMatch.match(runs, context.toolSteps),
    [runs, context.toolSteps],
  );
  const cards = (items: readonly JobCiRun[] | undefined) =>
    items?.length ? (
      <div className="flex flex-col gap-1.5">
        {items.map((run) => (
          <JobCiCard
            key={run.id}
            projectId={context.projectId}
            projectSlug={context.projectSlug}
            run={run}
          />
        ))}
      </div>
    ) : null;

  return {
    renderForStep: (step) => cards(matched.byStep.get(JobCiMatch.keyOf(step))),
    renderFallback: () => cards(matched.rest),
  };
};
