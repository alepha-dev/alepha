import { useAction, useClient, useQuery, useStore } from "alepha/react";

import type { JobCiRunController } from "../../../../../../api/controllers/JobCiRunController.ts";
import { JobCiRuns } from "../../../../../../api/schemas/JobCiRuns.ts";
import type { JobCiRun } from "../../../../../../api/schemas/jobCiRunSchema.ts";
import { currentProjectAtom } from "../../../../atoms/currentProjectAtom.ts";
import { canInProject } from "../../../../helpers/projectRank.ts";

export interface UseJobCiRunsOptions {
  projectId: number;
  hostJobIds: readonly string[];
  /**
   * What tells that a run may have started: the runs are read again when it
   * changes.
   */
  since?: string;
  /**
   * A step that starts one runs now.
   */
  starting?: boolean;
  /**
   * It shows what the session's cards read, and asks for no read itself.
   */
  follows?: boolean;
}

/**
 * How many of a session's jobs, its latest, are looked up: what the route
 * takes.
 */
const MAX_JOBS = 25;

/**
 * The CI runs the jobs of a session started, read again every two seconds
 * while one of them moves and never otherwise. Shared by its key: the
 * session's cards and its top bar are one read.
 */
export const useJobCiRuns = (options: UseJobCiRunsOptions): JobCiRun[] => {
  const [project] = useStore(currentProjectAtom);
  const api = useClient<JobCiRunController>();
  // The latest one comes first, then all of them, oldest first.
  const [latest, ...others] = new Set(options.hostJobIds.filter(Boolean));
  const jobIds = [latest, ...others.slice(1 - MAX_JOBS)]
    .filter(Boolean)
    .join(",");
  const enabled =
    jobIds.length > 0 &&
    project?.id === options.projectId &&
    canInProject(project, "machine:read");
  const key = ["job-ci-runs", options.projectId, jobIds];
  const query = useQuery(
    {
      key,
      enabled,
      keepPreviousData: true,
      handler: () =>
        api.listJobCiRuns({
          params: { projectId: options.projectId },
          query: { jobIds },
        }),
    },
    [enabled, options.projectId, jobIds, options.since],
  );
  const moves =
    enabled &&
    !options.follows &&
    (options.starting ||
      query.data?.runs.some((run) => JobCiRuns.moving(run)) === true);
  useAction(
    {
      runEvery: moves ? [2, "seconds"] : undefined,
      handler: async () => {
        await query.refetch();
      },
    },
    [moves, query.refetch],
  );
  return enabled ? (query.data?.runs ?? NONE) : NONE;
};

const NONE: JobCiRun[] = [];
