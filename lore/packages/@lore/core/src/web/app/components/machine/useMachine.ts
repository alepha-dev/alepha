import { useToast } from "@alepha/ui";
import { DateTimeProvider } from "alepha/datetime";
import {
  liveRefresh,
  useAlepha,
  useClient,
  useInject,
  useQuery,
  useQueryClient,
  useStore,
} from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useRouterState } from "alepha/react/router";
import { useCallback, useMemo } from "react";

import type { ProjectMachineController } from "../../../../api/controllers/ProjectMachineController.ts";
import type { MachineDetail } from "../../../../api/schemas/machineResourceSchema.ts";
import {
  type MachineRunnersInventory,
  machineRunnersInventorySchema,
  machineToolSchema,
} from "../../../../machine/schemas/machineRunnersInventorySchema.ts";
import { currentProjectAtom } from "../../atoms/currentProjectAtom.ts";
import {
  type ActiveMachineUpgrade,
  machineUpgradesAtom,
} from "../../atoms/machineUpgradesAtom.ts";
import { MachineUpgradeState } from "./machineUpgradeState.ts";

export interface UseMachineOptions {
  /**
   * Poll `getMachine` while a Bay upgrade is in progress or pending on this
   * machine (#Q5724). Enabled on `MachineLayout` alone so child tabs share the
   * same cached query without starting duplicate pollers.
   */
  watchUpgrade?: boolean;
}

/**
 * The machine the console is open on (#Q5091), read once per tab from
 * `getMachine` under one key, so the layout and its tab share the read and
 * a write that invalidates `project-machine` refreshes both.
 */
export const useMachine = (options?: UseMachineOptions) => {
  const watchUpgrade = options?.watchUpgrade === true;
  const alepha = useAlepha();
  const api = useClient<ProjectMachineController>();
  const queryClient = useQueryClient();
  const dateTime = useInject(DateTimeProvider);
  const toaster = useToast();
  const { tr } = useI18n();
  const [project] = useStore(currentProjectAtom);
  const [upgradeState] = useStore(machineUpgradesAtom);
  const state = useRouterState();
  const slug = String(state.params?.machineSlug ?? "");

  const activeUpgrade = useMemo<ActiveMachineUpgrade | undefined>(
    () =>
      Object.values(upgradeState.active).find(
        (it) => it.projectId === project?.id && it.slug === slug,
      ),
    [upgradeState.active, project?.id, slug],
  );
  const pendingUpgrade = useMemo(
    () =>
      Object.values(upgradeState.pending).find(
        (it) => it.projectId === project?.id && it.slug === slug,
      ),
    [upgradeState.pending, project?.id, slug],
  );

  const shouldPoll =
    watchUpgrade &&
    (Boolean(activeUpgrade) ||
      Boolean(pendingUpgrade && !pendingUpgrade.timedOut));

  const reconcileUpgrade = useCallback(
    (projectId: number, detail: MachineDetail) => {
      const now = dateTime.nowMillis();
      const store = alepha.store.get(machineUpgradesAtom);
      const nextActive = { ...store.active };
      const nextPending = { ...store.pending };
      const nextCancelled = { ...store.cancelledPending };
      let storeChanged = false;
      let shouldInvalidateList = false;

      // 1. Track deferred pendingUpgradeVersion transitions.
      if (detail.pendingUpgradeVersion) {
        const existing = nextPending[detail.id];
        const sameTarget =
          existing && existing.targetVersion === detail.pendingUpgradeVersion;
        const startedAt = sameTarget ? existing.startedAt : now;
        const timedOut = now - startedAt >= MachineUpgradeState.POLL_TIMEOUT_MS;
        if (
          !sameTarget ||
          existing.fromVersion !== detail.version ||
          existing.timedOut !== timedOut ||
          existing.slug !== detail.slug
        ) {
          nextPending[detail.id] = {
            projectId,
            slug: detail.slug,
            fromVersion: sameTarget ? existing.fromVersion : detail.version,
            targetVersion: detail.pendingUpgradeVersion,
            pendingAt: detail.pendingUpgradeAt ?? existing?.pendingAt,
            startedAt,
            timedOut,
          };
          storeChanged = true;
        }
        if (nextCancelled[detail.id]) {
          delete nextCancelled[detail.id];
          storeChanged = true;
        }
        if (nextActive[detail.id]) {
          delete nextActive[detail.id];
          storeChanged = true;
        }
      } else if (nextPending[detail.id]) {
        const prev = nextPending[detail.id];
        delete nextPending[detail.id];
        storeChanged = true;
        shouldInvalidateList = true;
        if (nextCancelled[detail.id]) {
          delete nextCancelled[detail.id];
        } else if (
          MachineUpgradeState.isUpgraded(
            detail,
            prev.fromVersion,
            prev.targetVersion,
          )
        ) {
          toaster.success(
            tr("machines.toast.upgraded", {
              args: [detail.slug, detail.version ?? prev.targetVersion],
            }),
          );
        } else if (!nextActive[detail.id]) {
          // Inspect recent upgrade commands to distinguish a dispatched upgrade
          // (or immediate failure) from an external cancellation.
          const cutoff = prev.pendingAt
            ? Date.parse(prev.pendingAt)
            : prev.startedAt - 60_000;
          const recentUpgrade = detail.commands.find(
            (cmd) =>
              cmd.kind === "upgrade" && Date.parse(cmd.createdAt) >= cutoff,
          );
          if (recentUpgrade?.status === "failed") {
            toaster.error(
              recentUpgrade.error ??
                tr("machines.toast.upgradeFailed", { args: [detail.slug] }),
            );
          } else if (
            recentUpgrade &&
            (recentUpgrade.status === "queued" ||
              recentUpgrade.status === "running")
          ) {
            nextActive[detail.id] = {
              projectId,
              slug: detail.slug,
              fromVersion: prev.fromVersion,
              targetVersion: prev.targetVersion,
              commandId: recentUpgrade.id,
              startedAt: now,
            };
          }
        }
      } else if (nextCancelled[detail.id]) {
        delete nextCancelled[detail.id];
        storeChanged = true;
      }

      // 2. Check active upgrade for failure, completion, or timeout.
      const tracked = nextActive[detail.id];
      if (tracked) {
        const failedCmd = tracked.commandId
          ? detail.commands.find(
              (cmd) => cmd.id === tracked.commandId && cmd.status === "failed",
            )
          : detail.commands.find(
              (cmd) =>
                cmd.kind === "upgrade" &&
                cmd.status === "failed" &&
                Date.parse(cmd.createdAt) >= tracked.startedAt - 60_000,
            );
        if (failedCmd) {
          delete nextActive[detail.id];
          storeChanged = true;
          shouldInvalidateList = true;
          toaster.error(
            failedCmd.error ??
              tr("machines.toast.upgradeFailed", { args: [detail.slug] }),
          );
        } else if (
          MachineUpgradeState.isUpgraded(
            detail,
            tracked.fromVersion,
            tracked.targetVersion,
          )
        ) {
          delete nextActive[detail.id];
          storeChanged = true;
          shouldInvalidateList = true;
          toaster.success(
            tr("machines.toast.upgraded", {
              args: [
                detail.slug,
                detail.version ?? tracked.targetVersion ?? "",
              ],
            }),
          );
        } else if (
          now - tracked.startedAt >=
          MachineUpgradeState.POLL_TIMEOUT_MS
        ) {
          delete nextActive[detail.id];
          storeChanged = true;
          toaster.warning(
            tr("machines.toast.upgradeTimedOut", { args: [detail.slug] }),
          );
        }
      }

      if (storeChanged) {
        alepha.store.set(machineUpgradesAtom, {
          active: nextActive,
          pending: nextPending,
          cancelledPending: nextCancelled,
        });
      }
      if (shouldInvalidateList) {
        queryClient.invalidate(["project-machines", projectId]);
      }
    },
    [alepha, dateTime, queryClient, toaster, tr],
  );

  const query = useQuery(
    {
      enabled: Boolean(project && slug),
      key: ["project-machine", project?.id, slug],
      keepPreviousData: true,
      // Every section of the machine console calls `useMachine()` under the
      // same key; a short stale window lets them share the initial load and
      // keeps keyed section remounts after a save from re-fetching right after
      // the save's own `refetch()`.
      ...(watchUpgrade
        ? liveRefresh(shouldPoll, {
            staleTime: [5, "seconds"],
            runEvery: MachineUpgradeState.POLL_MS,
          })
        : { staleTime: [5, "seconds"] as [number, "seconds"] }),
      handler: async ({ signal }): Promise<MachineDetail | undefined> => {
        if (!project) return undefined;
        const detail = await api.getMachine(
          { params: { projectId: project.id, machine: slug } },
          { request: { signal } },
        );
        if (signal?.aborted) return detail;
        reconcileUpgrade(project.id, detail);
        return detail;
      },
    },
    [api, project?.id, slug],
  );

  const trackUpgrade = useCallback(
    (
      machine: Pick<MachineDetail, "id" | "slug" | "version" | "targetVersion">,
      queued: { commandId?: string; version?: string; pending?: boolean },
    ) => {
      if (!project) return;
      const now = dateTime.nowMillis();
      const store = alepha.store.get(machineUpgradesAtom);
      const nextActive = { ...store.active };
      const nextPending = { ...store.pending };
      const nextCancelled = { ...store.cancelledPending };
      delete nextCancelled[machine.id];
      if (queued.pending) {
        delete nextActive[machine.id];
        nextPending[machine.id] = {
          projectId: project.id,
          slug: machine.slug,
          fromVersion: machine.version,
          targetVersion: queued.version ?? machine.targetVersion ?? "",
          startedAt: now,
          timedOut: false,
        };
      } else {
        delete nextPending[machine.id];
        nextActive[machine.id] = {
          projectId: project.id,
          slug: machine.slug,
          fromVersion: machine.version,
          targetVersion: queued.version ?? machine.targetVersion,
          commandId: queued.commandId,
          startedAt: now,
        };
      }
      alepha.store.set(machineUpgradesAtom, {
        active: nextActive,
        pending: nextPending,
        cancelledPending: nextCancelled,
      });
      queryClient.invalidate(["project-machines", project.id]);
    },
    [alepha, dateTime, project, queryClient],
  );

  const markPendingUpgradeCancelled = useCallback(
    (machineId: string) => {
      const store = alepha.store.get(machineUpgradesAtom);
      const nextActive = { ...store.active };
      delete nextActive[machineId];
      alepha.store.set(machineUpgradesAtom, {
        active: nextActive,
        pending: store.pending,
        cancelledPending: { ...store.cancelledPending, [machineId]: true },
      });
    },
    [alepha],
  );

  const clearPendingUpgradeCancelled = useCallback(
    (machineId: string) => {
      const store = alepha.store.get(machineUpgradesAtom);
      if (!store.cancelledPending[machineId]) return;
      const nextCancelled = { ...store.cancelledPending };
      delete nextCancelled[machineId];
      alepha.store.set(machineUpgradesAtom, {
        active: store.active,
        pending: store.pending,
        cancelledPending: nextCancelled,
      });
    },
    [alepha],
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
    upgrading: Boolean(activeUpgrade),
    activeUpgrade,
    trackUpgrade,
    markPendingUpgradeCancelled,
    clearPendingUpgradeCancelled,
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
