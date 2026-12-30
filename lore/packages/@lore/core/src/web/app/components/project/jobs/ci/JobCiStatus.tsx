import { useI18n } from "alepha/react/i18n";

import { JobCiRuns } from "../../../../../../api/schemas/JobCiRuns.ts";
import type { JobCiRun } from "../../../../../../api/schemas/jobCiRunSchema.ts";

export interface JobCiStatusProps {
  run: JobCiRun;
}

/**
 * How a CI run stands, in a few words.
 */
const JobCiStatus = (props: JobCiStatusProps) => {
  const { tr } = useI18n();
  const { run } = props;
  const failedJobs = run.jobs.filter((job) => job.state === "failed").length;
  switch (run.status) {
    case "starting":
      return <>{tr("jobs.ci.status.starting")}</>;
    case "queued":
      return (
        <>
          {run.waitsFor
            ? tr("jobs.ci.status.queued.machine", { args: [run.waitsFor] })
            : tr("jobs.ci.status.queued")}
        </>
      );
    case "cancelled":
      return <>{tr("jobs.ci.status.cancelled")}</>;
    case "passed":
      return (
        <span className="text-success-text">{tr("jobs.ci.status.passed")}</span>
      );
    case "timed_out":
      return (
        <span className="text-danger-text">
          {tr("jobs.ci.status.timedOut")}
        </span>
      );
    case "failed":
      return (
        <span className="text-danger-text">
          {run.jobs.length < 2 || failedJobs === 0
            ? tr("jobs.ci.status.failed")
            : failedJobs === 1
              ? tr("jobs.ci.status.failed.one")
              : tr("jobs.ci.status.failed.many", {
                  args: [String(failedJobs)],
                })}
        </span>
      );
    default: {
      const { ended, total } = JobCiRuns.counts(run);
      return (
        <>
          {failedJobs > 0 && (
            <span className="text-danger-text">
              {tr("jobs.ci.failedSoFar", { args: [String(failedJobs)] })}
              {" · "}
            </span>
          )}
          {total > 0 && (
            <span className="tabular-nums">
              {tr("jobs.ci.of", { args: [String(ended), String(total)] })}
            </span>
          )}
        </>
      );
    }
  }
};

export default JobCiStatus;
