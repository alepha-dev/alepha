import { textLinkUnderlineClassName } from "@alepha/ui";
import type { HostJobResource } from "@lore/core/schemas";
import { AgentJobStepper, InspectorSection } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";

import JobUsualBar from "./JobUsualBar.tsx";
import ProjectJobLandingBatch from "./ProjectJobLandingBatch.tsx";
import ProjectJobPullRequests from "./ProjectJobPullRequests.tsx";

export interface JobSessionOperationalSectionProps {
  job: HostJobResource;
  projectSlug: string;
  /**
   * Pull request number from `?land=<number>`: opens its Land the PR dialog
   * automatically when the `Job` session loads (#E236 Review Decision 3).
   */
  land?: number;
}

/**
 * Operational rail widgets ported from `ProjectJobAside` into
 * `AssistantHarnessInspector` for `Job` Agent Sessions (#E236 Review Decision 3,
 * #Q5600): live step progress (`AgentJobStepper`), usual runtime bar
 * (`JobUsualBar`), pull-request landing & fixing controls
 * (`ProjectJobPullRequests` + `?land=<number>`), landing batch summary
 * (`ProjectJobLandingBatch`), and queued-machines link.
 */
const JobSessionOperationalSection = (
  props: JobSessionOperationalSectionProps,
) => {
  const { tr } = useI18n();
  const { job } = props;
  const hasProgress =
    Boolean(job.steps) ||
    (!job.steps &&
      job.status === "running" &&
      Boolean(job.usual) &&
      Boolean(job.startedAt));
  const hasPrs = Boolean(job.pullRequests?.length);
  const hasBatch = Boolean(job.landingBatch);
  const isQueued = job.status === "queued";
  const failedExit = job.exitCode !== undefined && job.exitCode !== 0;

  if (!hasProgress && !hasPrs && !hasBatch && !isQueued && !failedExit) {
    return null;
  }

  return (
    <div data-testid="job-session-operational" className="flex flex-col">
      {hasProgress && (
        <InspectorSection title={tr("jobs.field.progress")} separator>
          <div className="py-1">
            {job.steps && (
              <AgentJobStepper
                steps={job.steps}
                {...(job.pace ? { pace: job.pace } : {})}
                {...(job.overrun ? { overrun: job.overrun } : {})}
                running={job.status === "running"}
                {...(job.startedAt ? { startedAt: job.startedAt } : {})}
                timeoutSeconds={job.input.timeoutSeconds}
              />
            )}
            {!job.steps &&
              job.status === "running" &&
              job.usual &&
              job.startedAt && (
                <JobUsualBar usual={job.usual} startedAt={job.startedAt} />
              )}
          </div>
        </InspectorSection>
      )}

      {isQueued && (
        <InspectorSection title={tr("jobs.field.machines")} separator>
          <div className="py-1 text-xs">
            <Link
              href={`/${props.projectSlug}/settings/machines?module=runners${
                job.input.agent ? `&agent=${job.input.agent}` : ""
              }`}
              className={textLinkUnderlineClassName}
              data-testid="job-machines"
            >
              {tr("jobs.machines.couldRun")}
            </Link>
          </div>
        </InspectorSection>
      )}

      {hasPrs && (
        <InspectorSection title={tr("jobs.field.pullRequest")} separator>
          <div className="py-1">
            <ProjectJobPullRequests
              job={job}
              projectSlug={props.projectSlug}
              {...(props.land ? { land: props.land } : {})}
            />
          </div>
        </InspectorSection>
      )}

      {hasBatch && job.landingBatch && (
        <InspectorSection title={tr("jobs.field.landingBatch")} separator>
          <div className="py-1">
            <ProjectJobLandingBatch batch={job.landingBatch} />
          </div>
        </InspectorSection>
      )}

      {failedExit && (
        <InspectorSection title={tr("jobs.field.exit")} separator>
          <div
            data-testid="job-exit-code"
            className="text-danger-text py-1 font-mono text-xs"
          >
            {String(job.exitCode)}
          </div>
        </InspectorSection>
      )}
    </div>
  );
};

export default JobSessionOperationalSection;
