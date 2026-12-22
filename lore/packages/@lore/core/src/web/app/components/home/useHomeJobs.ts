import { useClient, useInject, useQuery } from "alepha/react";

import type { HostJobController } from "../../../../api/controllers/HostJobController.ts";
import type { HostJobResource } from "../../../../api/schemas/hostJobResourceSchema.ts";
import { HOST_JOB_CHANGED } from "../../../../api/schemas/hostJobValues.ts";
import { MemberFeedHub } from "../../services/MemberFeedHub.ts";
import { useMemberFeed } from "../shared/useMemberFeed.ts";

const HOME_JOBS_KEY = "home-jobs";

/**
 * The jobs running in every project of the reader (#Q6097), read again when
 * one starts or ends. No polling, as for the board.
 */
export const useHomeJobs = (initial?: HostJobResource[]): HostJobResource[] => {
  const jobApi = useClient<HostJobController>();
  const jobs = useQuery(
    {
      key: [HOME_JOBS_KEY],
      initialData: initial,
      refetchOnFocus: true,
      keepPreviousData: true,
      handler: async () => (await jobApi.listMyRunningJobs()).items,
      // Home works without them.
      onError: () => {},
    },
    [jobApi],
  );

  const hub = useInject(MemberFeedHub);
  const refresh = () => hub.refresh([HOME_JOBS_KEY]);
  useMemberFeed(HOST_JOB_CHANGED, refresh, refresh);

  return jobs.data ?? [];
};
