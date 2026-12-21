import type { HostJobController } from "@lore/core/api";
import type { JobStepFull } from "@lore/core/schemas";
import { useClient, useQuery } from "alepha/react";
import { useState } from "react";

/**
 * Where a card reads the steps it cut, whole (#Q5878): the job that ran
 * them and their `tool_use` ids.
 */
export interface JobStepsSource {
  jobId: string;
  stepIds: string[];
}

/**
 * The steps a job session's card cut, read back whole from the job's log
 * once asked (#Q5878): the card shows them in place, never sending the
 * reader to the job page, which leads back to this session.
 */
export const useJobStepsFull = (source: JobStepsSource | undefined) => {
  const api = useClient<HostJobController>();
  const [asked, setAsked] = useState(false);
  const ids = source?.stepIds.join(",") ?? "";
  const query = useQuery(
    {
      enabled: asked && Boolean(source) && ids.length > 0,
      key: ["job-steps", source?.jobId, ids],
      // An ended step never changes.
      staleTime: [1, "hour"],
      handler: () =>
        api.getJobSteps({
          params: { jobId: source!.jobId },
          query: { ids },
        }),
    },
    [api, source?.jobId, ids, asked],
  );
  const steps: JobStepFull[] | undefined = query.data?.steps;
  return {
    // Asked again after a read that failed: read again.
    ask: () => (asked ? void query.refetch() : setAsked(true)),
    asked,
    loading: query.loading,
    steps,
  };
};
