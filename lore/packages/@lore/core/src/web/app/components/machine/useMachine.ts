import { useClient, useQuery, useStore } from "alepha/react";
import { useRouterState } from "alepha/react/router";
import { useMemo } from "react";

import type { ProjectMachineController } from "../../../../api/controllers/ProjectMachineController.ts";
import type { MachineDetail } from "../../../../api/schemas/machineResourceSchema.ts";
import {
  type MachineRunnersInventory,
  machineRunnersInventorySchema,
  machineToolSchema,
} from "../../../../machine/schemas/machineRunnersInventorySchema.ts";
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
      // Every section of the machine console calls `useMachine()` under the
      // same key; a short stale window lets them share the initial load and
      // keeps keyed section remounts after a save from re-fetching right after
      // the save's own `refetch()`.
      staleTime: [5, "seconds"],
      handler: async (): Promise<MachineDetail | undefined> =>
        project
          ? await api.getMachine({
              params: { projectId: project.id, machine: slug },
            })
          : undefined,
    },
    [api, project?.id, slug],
  );
  // The runners part, typed once here (#Q5300): undefined when the module
  // is off, or the part is not one this Lore can read.
  const runners = useMemo(
    () => runnersOf(query.data),
    [query.data?.inventory?.runners],
  );
  return {
    api,
    project,
    slug,
    machine: query.data,
    runners,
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

/**
 * The runners part of a machine's inventory, parsed with Bay's schema
 * (`@lore/core/machine`), or undefined when it reports none or one this
 * Lore cannot read.
 */
export const runnersOf = (
  machine: MachineDetail | undefined,
): MachineRunnersInventory | undefined => {
  const part = machine?.inventory?.runners;
  const parsed = machineRunnersInventorySchema.safeParse(part);
  if (parsed.success) return parsed.data;
  // A tool shaped as this Lore does not know (an older or newer Bay) costs
  // that tool, not the tab: the part is read again without it.
  if (!part || typeof part !== "object" || !Array.isArray(part.tools)) {
    return undefined;
  }
  const tools = (part.tools as unknown[]).filter(
    (tool) => machineToolSchema.safeParse(tool).success,
  );
  const again = machineRunnersInventorySchema.safeParse({ ...part, tools });
  return again.success ? again.data : undefined;
};
