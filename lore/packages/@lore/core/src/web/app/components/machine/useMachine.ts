import { useClient, useQuery, useStore } from "alepha/react";
import { useRouterState } from "alepha/react/router";

import type { ProjectMachineController } from "../../../../api/controllers/ProjectMachineController.ts";
import type { MachineDetail } from "../../../../api/schemas/machineResourceSchema.ts";
import { currentProjectAtom } from "../../atoms/currentProjectAtom.ts";

/**
 * The machine the console is open on (#Q5091), read once per tab from
 * `getMachine` under one key, so the layout and its tab share the read and
 * a write that invalidates `project-machine` refreshes both.
 */
export const useMachine = () => {
  const api = useClient<ProjectMachineController>();
  const [project] = useStore(currentProjectAtom);
  const state = useRouterState();
  const slug = String(state.params?.machineSlug ?? "");
  const query = useQuery(
    {
      enabled: Boolean(project && slug),
      key: ["project-machine", project?.id, slug],
      keepPreviousData: true,
      handler: async (): Promise<MachineDetail | undefined> =>
        project
          ? await api.getMachine({
              params: { projectId: project.id, machine: slug },
            })
          : undefined,
    },
    [api, project?.id, slug],
  );
  return {
    api,
    project,
    slug,
    machine: query.data,
    loading: query.loading,
    error: query.error,
    refetch: query.refetch,
  };
};

/**
 * A part of the machine's last inventory, as Bay registered it (`host`,
 * `apps`, `stacks`, `ingress`, `runners`), or undefined.
 */
export const inventoryPart = (
  machine: MachineDetail | undefined,
  part: string,
): Record<string, any> | undefined => {
  const value = machine?.inventory?.[part];
  return value && typeof value === "object"
    ? (value as Record<string, any>)
    : undefined;
};
