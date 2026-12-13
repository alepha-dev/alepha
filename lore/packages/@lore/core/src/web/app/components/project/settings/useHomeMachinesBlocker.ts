import { useClient, useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";

import type { ProjectMachineController } from "../../../../../api/controllers/ProjectMachineController.ts";
import type { ProjectBlockedAct } from "../../../registries/ProjectBlockerRegistry.ts";
import type { I18n } from "../../../services/I18n.ts";

/**
 * The line saying which machines block deleting a project (#Q3281): the ones
 * it is the home of, which the server refuses (`MachineHomeGuards`). Quiet
 * while loading and on a failure: the server guard is the authority, this
 * only says it first.
 */
export const useHomeMachinesBlocker = (
  projectId: number,
  act: ProjectBlockedAct,
): string | undefined => {
  const api = useClient<ProjectMachineController>();
  const { tr } = useI18n<I18n, "en">();
  const relevant = act === "delete";

  const machines = useQuery(
    {
      enabled: relevant && projectId > 0,
      key: ["project-home-machines", projectId],
      handler: () => api.listMachines({ params: { projectId } }),
      onError: () => {},
    },
    [api, projectId, relevant],
  ).data?.items.filter((machine) => machine.home);

  if (!relevant || !machines?.length) return undefined;
  const slugs = machines.map((machine) => machine.slug).join(", ");
  return tr("machines.blocker.delete", { args: [slugs] });
};
