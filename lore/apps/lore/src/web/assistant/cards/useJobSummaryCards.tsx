import type { HostJobController } from "@lore/core/api";
import { HOST_JOB_TERMINAL } from "@lore/core/schemas";
import type { JobChildCardContext, JobChildCardRenderer } from "@lore/core/web";
import { useClient, useQuery } from "alepha/react";
import { useMemo } from "react";

import { JobSummary } from "./JobSummary.ts";
import JobSummaryCard from "./JobSummaryCard.tsx";

/**
 * `JobChildCardRegistry` entry of the Job done card (#Q5809): once the
 * session's host job has ended, one card after the transcript with its
 * outcome, its stats and what it produced. It reads the job through the
 * Agents page's own query, which `job.changed` refreshes, so it appears
 * live when the job ends; absent while the job is queued or runs.
 */
export const useJobSummaryCards = (
  context: JobChildCardContext,
): JobChildCardRenderer => {
  const api = useClient<HostJobController>();
  const job = useQuery(
    {
      key: ["job-session-host-job", context.hostJobId],
      enabled: Boolean(context.hostJobId),
      staleTime: [2, "seconds"],
      handler: () => api.getJob({ params: { jobId: context.hostJobId } }),
    },
    [api, context.hostJobId],
  );
  // The counts and the stats are the same job's (#Q5826): the latest one,
  // whose outcome, duration and cost the card shows.
  const produced = useMemo(
    () =>
      JobSummary.produced(
        JobSummary.stepsOfJob(
          context.toolSteps,
          context.hostJobId,
          context.hostJobIds.length,
        ),
        context.branch,
        context.workspace,
      ),
    [
      context.toolSteps,
      context.hostJobId,
      context.hostJobIds.length,
      context.branch,
      context.workspace,
    ],
  );
  const ended =
    !context.running &&
    job.data?.id === context.hostJobId &&
    HOST_JOB_TERMINAL.includes(job.data.status);

  return {
    renderForStep: () => null,
    renderFallback: () =>
      ended ? (
        <JobSummaryCard
          job={job.data!}
          produced={produced}
          onFocus={context.focusStep}
        />
      ) : null,
  };
};
