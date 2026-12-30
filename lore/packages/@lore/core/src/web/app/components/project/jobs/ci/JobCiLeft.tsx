import { useI18n } from "alepha/react/i18n";

import { JobCiRuns } from "../../../../../../api/schemas/JobCiRuns.ts";
import type { JobCiRun } from "../../../../../../api/schemas/jobCiRunSchema.ts";
import { useElapsed } from "../../../../hooks/useElapsed.ts";
import { LiveFormat } from "../../../../services/LiveFormat.ts";

export interface JobCiLeftProps {
  run: JobCiRun;
}

/**
 * What is left of a running CI run, by its last one that passed. Nothing
 * without one, or once it takes longer.
 */
const JobCiLeft = (props: JobCiLeftProps) => {
  const { tr } = useI18n();
  const { run } = props;
  const elapsed = useElapsed(run.startedAt, run.status === "running");
  if (elapsed === undefined || !run.startedAt) return null;
  const left = JobCiRuns.leftMs(run, Date.parse(run.startedAt) + elapsed);
  if (left === undefined) return null;
  // By ten seconds: it is a guess, and one that ticks reads as a promise.
  const rounded = Math.ceil(left / 10_000) * 10_000;
  return (
    <span
      data-testid="job-ci-left"
      className="text-muted-foreground shrink-0 font-mono text-[11px] tabular-nums max-sm:hidden"
    >
      {tr("jobs.ci.left", { args: [LiveFormat.elapsed(rounded)] })}
    </span>
  );
};

export default JobCiLeft;
