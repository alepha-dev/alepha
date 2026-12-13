import type { ProjectMachineController } from "@lore/core/api";
import { currentProjectAtom } from "@lore/core/web";
import { useClient, useQuery, useStore } from "alepha/react";

import type { StackController } from "../../../../../api/controllers/StackController.ts";

/**
 * The project's stacks and the machines lent to it, the two reads every stack
 * page starts from. Keyed `["stacks", projectId]`, which every stack write
 * invalidates.
 */
export const useProjectStacks = () => {
  const stackApi = useClient<StackController>();
  const machineApi = useClient<ProjectMachineController>();
  const [project] = useStore(currentProjectAtom);

  const stacks = useQuery(
    {
      enabled: Boolean(project),
      key: ["stacks", project?.id],
      keepPreviousData: true,
      handler: async () => {
        if (!project) return undefined;
        return await stackApi.listStacks({ params: { projectId: project.id } });
      },
    },
    [project?.id],
  );

  // A key without `machine:read` reads none.
  const machines = useQuery(
    {
      enabled: Boolean(project),
      key: ["project-machines", project?.id],
      handler: async () => {
        if (!project) return undefined;
        return await machineApi
          .listMachines({ params: { projectId: project.id } })
          .catch(() => ({ items: [] }));
      },
    },
    [project?.id],
  );

  return {
    project,
    stacks: stacks.data?.items ?? [],
    loading: stacks.loading,
    error: stacks.error,
    machines: machines.data?.items ?? [],
  };
};
