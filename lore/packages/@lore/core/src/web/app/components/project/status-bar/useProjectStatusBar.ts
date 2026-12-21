import { useClient, useQuery } from "alepha/react";

import type { ProjectStatusBarController } from "../../../../../api/controllers/ProjectStatusBarController.ts";

/**
 * The project status bar's data, `getProjectStatusBar`, under one query key
 * (`["project-status-bar", projectId]`): the bar and a registered segment
 * that reads part of it (the Jobs popover reads `landing`, #Q5846) share a
 * single request and a single refresh. The bar itself refreshes it on
 * `job.changed` frames.
 */
export const useProjectStatusBar = (
  projectId: number | undefined,
  enabled = true,
) => {
  const api = useClient<ProjectStatusBarController>();
  const on = enabled && projectId !== undefined;
  return useQuery(
    {
      enabled: on,
      key: ["project-status-bar", projectId],
      staleTime: [60, "seconds"],
      keepPreviousData: true,
      handler: () =>
        api.getProjectStatusBar({
          params: { projectId: projectId as number },
        }),
      onError: () => {},
    },
    [api, projectId, on],
  );
};
