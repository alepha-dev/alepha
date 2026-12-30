import { useI18n } from "alepha/react/i18n";

import type {
  JobCiJob,
  JobCiProvider,
} from "../../../../../../api/schemas/jobCiRunSchema.ts";
import type {
  JobCiState,
  JobCiStep,
} from "../../../../../../api/schemas/jobCiStepSchema.ts";
import JobCiFold from "./JobCiFold.tsx";
import JobCiStepRow from "./JobCiStepRow.tsx";

export interface JobCiStepsProps {
  projectId: number;
  ci: JobCiProvider;
  job: JobCiJob;
}

/**
 * How many steps show without folding those that need no attention.
 */
const ALL_SHOWN = 12;

/**
 * The steps of a CI job, in their order. In a long one, those that passed,
 * were skipped or are to come fold to a line each.
 */
const JobCiSteps = (props: JobCiStepsProps) => {
  const { tr } = useI18n();
  const { job } = props;
  const placed = job.steps.map((step, index) => ({ step, index }));
  const row = (it: { step: JobCiStep; index: number }) => (
    <JobCiStepRow
      // A step's place is its identity: two may share a name.
      key={it.index}
      step={it.step}
      place={{
        projectId: props.projectId,
        ci: props.ci,
        ciJobId: job.id,
        step: it.index,
      }}
      url={job.url}
    />
  );
  if (placed.length <= ALL_SHOWN) return <>{placed.map(row)}</>;

  const by = (...states: JobCiState[]) =>
    placed.filter((it) => states.includes(it.step.state));
  const passed = by("passed");
  const skipped = by("skipped");
  const next = by("pending");
  const count = (items: unknown[]) => ({ args: [String(items.length)] });
  return (
    <>
      {passed.length > 0 && (
        <JobCiFold
          state="passed"
          label={
            passed.length === 1
              ? tr("jobs.ci.steps.passed.one")
              : tr("jobs.ci.steps.passed", count(passed))
          }
          ms={passed.reduce((sum, it) => sum + (it.step.ms ?? 0), 0)}
        >
          {passed.map(row)}
        </JobCiFold>
      )}
      {by("running", "failed").map(row)}
      {skipped.length > 0 && (
        <JobCiFold
          state="skipped"
          label={
            skipped.length === 1
              ? tr("jobs.ci.steps.skipped.one")
              : tr("jobs.ci.steps.skipped", count(skipped))
          }
        >
          {skipped.map(row)}
        </JobCiFold>
      )}
      {next.length > 0 && (
        <JobCiFold
          state="pending"
          label={
            next.length === 1
              ? tr("jobs.ci.steps.next.one")
              : tr("jobs.ci.steps.next", count(next))
          }
        >
          {next.map(row)}
        </JobCiFold>
      )}
    </>
  );
};

export default JobCiSteps;
