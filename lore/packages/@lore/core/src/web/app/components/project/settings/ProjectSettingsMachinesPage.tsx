import {
  Badge,
  Button,
  cn,
  SecretReveal,
  TimeAgo,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  textLinkUnderlineClassName,
  useDialog,
  useToast,
} from "@alepha/ui";
import {
  DataTable,
  type BulkAction,
  type BulkMenuAction,
  type DataTableFilterFields,
  type RowActionEntry,
} from "@alepha/ui/table";
import { z } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import {
  useAction,
  useAlepha,
  useClient,
  useInject,
  useQuery,
  useQueryClient,
  useStore,
} from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link, useRouter } from "alepha/react/router";
import {
  AlertTriangle,
  ArrowUpCircle,
  Blocks,
  Bot,
  CircleDot,
  Cpu,
  FolderOpen,
  KeyRound,
  Loader,
  Hourglass,
  Loader2,
  Plus,
  Power,
  PowerOff,
  RotateCw,
  Share2,
  SlidersHorizontal,
  Unlink,
  Server,
  Trash2,
  XCircle,
} from "lucide-react";
import { useCallback, useMemo, useState } from "react";

import type { AgentHostController } from "../../../../../api/controllers/AgentHostController.ts";
import type { ProjectMachineController } from "../../../../../api/controllers/ProjectMachineController.ts";
import type { MachineResource } from "../../../../../api/schemas/machineResourceSchema.ts";
import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";
import { machineUpgradesAtom } from "../../../atoms/machineUpgradesAtom.ts";
import { userProjectsAtom } from "../../../atoms/userProjectsAtom.ts";
import { PublicUrl } from "../../../services/PublicUrl.ts";
import { useUserProjects } from "../../account/useUserProjects.ts";
import MachineAlertsBadge from "../../machine/MachineAlertsBadge.tsx";
import {
  MachineBulk,
  type MachineBulkKind,
  type MachineBulkResult,
} from "../../machine/machineBulk.ts";
import MachineBulkConfigDialog from "../../machine/MachineBulkConfigDialog.tsx";
import MachineJobsCell from "../../machine/MachineJobsCell.tsx";
import MachineLendsCell from "../../machine/MachineLendsCell.tsx";
import MachineLoadCell from "../../machine/MachineLoadCell.tsx";
import MachineModuleBadge from "../../machine/MachineModuleBadge.tsx";
import MachineNewRunsSelect from "../../machine/MachineNewRunsSelect.tsx";
import {
  MachineSummaryFormat,
  machineStatusValues,
} from "../../machine/machineSummaryFormat.ts";
import { MachineSystem } from "../../machine/MachineSystem.ts";
import MachineSystemLogo from "../../machine/MachineSystemLogo.tsx";
import MachineUpgradeBadges from "../../machine/MachineUpgradeBadges.tsx";
import { MachineUpgradeState } from "../../machine/machineUpgradeState.ts";
import { useRank } from "../../shared/useRank.ts";
import MachineAgentsCell from "./MachineAgentsCell.tsx";
import ProjectSettingsMachineAddDialog from "./ProjectSettingsMachineAddDialog.tsx";

const INSTALL_URL = "https://alepha.dev/bay/install.sh";

/**
 * The project's machines (#Q4951, epic #E205): the computers running the
 * TypeScript Bay it holds or borrows, beside Hosts, which stays for the Go
 * Bay until #E207 removes it.
 *
 * Enrolling one shows the one command to run on it, with its one-time token,
 * once. A row says whether it is connected, which Bay it runs and which this
 * Lore installs, its modules and its ingress; Upgrade, on one row or on the
 * checked rows it fits (#Q5276, which replaced the toolbar's Upgrade all,
 * #Q5291), queues the `upgrade` command, refused by the server for an offline
 * machine or a downgrade. A borrowed machine is managed from its home project.
 *
 * New runs says which runs that name no machine each one takes (#Q6754,
 * #E274), set from the list by a member with `machine:update`, held or
 * borrowed; the toolbar counts the project's agent jobs that wait for one.
 */
const ProjectSettingsMachinesPage = () => {
  const { tr } = useI18n();
  const { can } = useRank();
  const alepha = useAlepha();
  const toaster = useToast();
  const dialog = useDialog();
  const api = useClient<ProjectMachineController>();
  const queryClient = useQueryClient();
  const [project] = useStore(currentProjectAtom);
  const [upgradeState] = useStore(machineUpgradesAtom);
  const router = useRouter();
  // The Jobs page is the prompts package's: core cannot name it typed.
  const anyRouter = useRouter<any>();
  const [install, setInstall] = useState<string | undefined>();
  const [addOpen, setAddOpen] = useState(false);
  // The selection the lanes and memory cap dialog is open on (#Q5276).
  const [configFor, setConfigFor] = useState<
    | { fit: MachineResource[]; left: MachineResource[]; done: () => void }
    | undefined
  >();
  useUserProjects();
  const [overview] = useStore(userProjectsAtom);
  const dateTime = useInject(DateTimeProvider);
  const publicUrl = useInject(PublicUrl);

  const activeUpgrades = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(upgradeState.active).filter(
          ([, entry]) => entry.projectId === project?.id,
        ),
      ),
    [upgradeState.active, project?.id],
  );
  const upgradingIds = useMemo(
    () => new Set(Object.keys(activeUpgrades)),
    [activeUpgrades],
  );
  const hasActivePending = useMemo(
    () =>
      Object.values(upgradeState.pending).some(
        (entry) => entry.projectId === project?.id && !entry.timedOut,
      ),
    [upgradeState.pending, project?.id],
  );
  const shouldPoll = upgradingIds.size > 0 || hasActivePending;

  const reconcileUpgrades = useCallback(
    (projectId: number, items: MachineResource[]) => {
      const now = dateTime.nowMillis();
      const store = alepha.store.get(machineUpgradesAtom);
      const nextActive = { ...store.active };
      const nextPending = { ...store.pending };
      const nextCancelled = { ...store.cancelledPending };
      let storeChanged = false;
      const settledDone: Array<{ slug: string; version: string }> = [];
      const settledTimedOut: string[] = [];
      const seenIds = new Set(items.map((it) => it.id));

      for (const row of items) {
        if (row.pendingUpgradeVersion) {
          const existing = nextPending[row.id];
          const sameTarget =
            existing && existing.targetVersion === row.pendingUpgradeVersion;
          const startedAt = sameTarget ? existing.startedAt : now;
          const timedOut =
            now - startedAt >= MachineUpgradeState.POLL_TIMEOUT_MS;
          if (
            !sameTarget ||
            existing.fromVersion !== row.version ||
            existing.timedOut !== timedOut ||
            existing.slug !== row.slug
          ) {
            nextPending[row.id] = {
              projectId,
              slug: row.slug,
              fromVersion: sameTarget ? existing.fromVersion : row.version,
              targetVersion: row.pendingUpgradeVersion,
              pendingAt: row.pendingUpgradeAt ?? existing?.pendingAt,
              startedAt,
              timedOut,
            };
            storeChanged = true;
          }
          if (nextCancelled[row.id]) {
            delete nextCancelled[row.id];
            storeChanged = true;
          }
          if (nextActive[row.id]) {
            delete nextActive[row.id];
            storeChanged = true;
          }
        } else if (nextPending[row.id]) {
          const prev = nextPending[row.id];
          delete nextPending[row.id];
          storeChanged = true;
          if (nextCancelled[row.id]) {
            delete nextCancelled[row.id];
          } else if (
            MachineUpgradeState.isUpgraded(
              row,
              prev.fromVersion,
              prev.targetVersion,
            )
          ) {
            settledDone.push({
              slug: row.slug,
              version: row.version ?? prev.targetVersion,
            });
          } else if (!nextActive[row.id]) {
            nextActive[row.id] = {
              projectId,
              slug: row.slug,
              fromVersion: prev.fromVersion,
              targetVersion: prev.targetVersion,
              startedAt: now,
            };
          }
        } else if (nextCancelled[row.id]) {
          delete nextCancelled[row.id];
          storeChanged = true;
        }
      }

      for (const [id, entry] of Object.entries(nextPending)) {
        if (entry.projectId === projectId && !seenIds.has(id)) {
          delete nextPending[id];
          storeChanged = true;
        }
      }

      for (const [id, entry] of Object.entries(nextActive)) {
        if (entry.projectId !== projectId) continue;
        const row = items.find((it) => it.id === id);
        if (!row) {
          delete nextActive[id];
          storeChanged = true;
          continue;
        }
        if (
          MachineUpgradeState.isUpgraded(
            row,
            entry.fromVersion,
            entry.targetVersion,
          )
        ) {
          delete nextActive[id];
          storeChanged = true;
          settledDone.push({
            slug: row.slug,
            version: row.version ?? entry.targetVersion ?? "",
          });
          continue;
        }
        if (now - entry.startedAt >= MachineUpgradeState.POLL_TIMEOUT_MS) {
          delete nextActive[id];
          storeChanged = true;
          settledTimedOut.push(row.slug);
        }
      }

      if (storeChanged) {
        alepha.store.set(machineUpgradesAtom, {
          active: nextActive,
          pending: nextPending,
          cancelledPending: nextCancelled,
        });
      }
      for (const done of settledDone) {
        toaster.success(
          tr("machines.toast.upgraded", { args: [done.slug, done.version] }),
        );
      }
      for (const slug of settledTimedOut) {
        toaster.warning(tr("machines.toast.upgradeTimedOut", { args: [slug] }));
      }
    },
    [alepha, dateTime, toaster, tr],
  );

  const list = useQuery(
    {
      enabled: project !== undefined,
      key: ["project-machines", project?.id],
      refetchOnFocus: true,
      runEvery: shouldPoll ? MachineUpgradeState.POLL_MS : undefined,
      handler: async ({ signal }) => {
        const projectId = project?.id as number;
        const result = await api.listMachines(
          { params: { projectId } },
          { request: { signal } },
        );
        if (signal?.aborted) return result;
        reconcileUpgrades(projectId, result.items);
        return result;
      },
    },
    [api, project?.id],
  );

  const trackUpgrade = useCallback(
    (
      machine: MachineResource,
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
      queryClient.invalidate(["project-machine", project.id, machine.slug]);
    },
    [alepha, dateTime, project, queryClient],
  );

  // Each machine's agents, and where a job gets their sign-in (#Q5288).
  const hostsApi = useClient<AgentHostController>();
  const agentHosts = useQuery(
    {
      enabled: project !== undefined,
      key: ["project-agent-hosts", project?.id],
      handler: () =>
        hostsApi.listProjectAgentHosts({
          params: { projectId: project?.id as number },
        }),
    },
    [hostsApi, project?.id],
  );
  // On every machine of the project, not the rows a filter leaves (#Q6757).
  const installedAgents = useMemo(
    () =>
      new Set(
        (agentHosts.data?.items ?? []).flatMap((host) =>
          (host.tools ?? []).filter((it) => it.found).map((it) => it.name),
        ),
      ),
    [agentHosts.data],
  );

  const line = (token: string) =>
    `curl -sSL ${INSTALL_URL} | sudo LORE_URL=${publicUrl.origin()} LORE_TOKEN=${token} sh`;

  const canCreate = can("machine:create");
  const canLend = can("machine:lend");

  const reenrolAction = useAction<[machine: MachineResource], void>(
    {
      handler: async (_ctx, machine) => {
        if (!project) return;
        const ok = await dialog.confirm({
          title: tr("machines.reenrol.title", { args: [machine.slug] }),
          description: tr("machines.reenrol.description"),
          confirmLabel: tr("machines.reenrol.confirm"),
          destructive: true,
        });
        if (!ok) return;
        const minted = await api.reenrolMachine({
          params: { projectId: project.id, machine: machine.id },
        });
        setInstall(line(minted.enrolmentToken));
        await list.refetch();
      },
    },
    [api, project, dialog, list, tr],
  );

  const upgradeAction = useAction<[machine: MachineResource], void>(
    {
      handler: async (_ctx, machine) => {
        if (!project || !MachineUpgradeState.offered(machine)) return;
        if (alepha.store.get(machineUpgradesAtom).active[machine.id]) return;
        const queued = await api.upgradeMachine({
          params: { projectId: project.id, machine: machine.id },
          body: {},
        });
        trackUpgrade(machine, queued);
        await list.refetch();
        toaster.success(
          tr(
            queued.pending
              ? "machines.toast.upgradePending"
              : "machines.toast.upgrading",
            {
              args: [machine.slug, queued.version ?? ""],
            },
          ),
        );
      },
    },
    [alepha, api, list, project, toaster, tr, trackUpgrade],
  );

  const cancelUpgradeAction = useAction<[machine: MachineResource], void>(
    {
      handler: async (_ctx, machine) => {
        if (!project) return;
        const before = alepha.store.get(machineUpgradesAtom);
        const nextActive = { ...before.active };
        delete nextActive[machine.id];
        alepha.store.set(machineUpgradesAtom, {
          active: nextActive,
          pending: before.pending,
          cancelledPending: { ...before.cancelledPending, [machine.id]: true },
        });
        try {
          await api.upgradeMachine({
            params: { projectId: project.id, machine: machine.id },
            body: { cancel: true },
          });
        } catch (error) {
          const current = alepha.store.get(machineUpgradesAtom);
          const restoredCancelled = { ...current.cancelledPending };
          delete restoredCancelled[machine.id];
          alepha.store.set(machineUpgradesAtom, {
            active: current.active,
            pending: current.pending,
            cancelledPending: restoredCancelled,
          });
          throw error;
        }
        queryClient.invalidate(["project-machine", project.id, machine.slug]);
        await list.refetch();
        toaster.success(
          tr("machines.toast.upgradeCancelled", { args: [machine.slug] }),
        );
      },
    },
    [alepha, api, list, project, queryClient, toaster, tr],
  );

  const deleteAction = useAction<[machine: MachineResource], void>(
    {
      handler: async (_ctx, machine) => {
        if (!project) return;
        const ok = await dialog.confirm({
          title: tr("machines.delete.title", { args: [machine.slug] }),
          description: tr("machines.delete.description"),
          confirmLabel: tr("machines.delete.confirm"),
          destructive: true,
        });
        if (!ok) return;
        await api.deleteMachine({
          params: { projectId: project.id, machine: machine.id },
        });
        await list.refetch();
        toaster.success(tr("machines.toast.deleted"));
      },
    },
    [api, project, dialog, list, toaster, tr],
  );

  const detachAction = useAction<[machine: MachineResource], void>(
    {
      handler: async (_ctx, machine) => {
        if (!project) return;
        const ok = await dialog.confirm({
          title: tr("machines.detach.title", { args: [machine.slug] }),
          description: tr("machines.detach.description", {
            args: [machine.homeProjectSlug ?? `#${machine.homeProjectId}`],
          }),
          confirmLabel: tr("machines.detach.confirm"),
          destructive: true,
        });
        if (!ok) return;
        await api.unlendMachine({
          params: {
            projectId: project.id,
            machine: machine.id,
            otherProjectId: project.id,
          },
        });
        queryClient.invalidate(["project-machines-borrowable", project.id]);
        await list.refetch();
        toaster.success(tr("machines.toast.detached"));
      },
    },
    [api, project, dialog, list, queryClient, toaster, tr],
  );

  const rows = list.data?.items ?? [];
  // The project's agent jobs that named no machine and wait (#Q6754).
  const waiting = list.data?.waiting ?? 0;
  const lentOptions = [
    ...new Map(
      rows
        .flatMap((row) => row.summary?.lends ?? [])
        // Lent to: a machine's home is not one of them.
        .filter((it) => !it.home)
        .map((it) => [
          String(it.id),
          { value: String(it.id), label: it.title },
        ]),
    ).values(),
  ];
  const agentOptions = [
    ...new Set(rows.flatMap((row) => row.summary?.agents ?? [])),
  ].map((agent) => ({ value: agent, label: agent }));
  const filterFields = {
    search: {
      preset: "search",
      placeholder: tr("machines.filter.search"),
    },
    status: {
      schema: z.array(z.enum(machineStatusValues)),
      label: tr("machines.filter.status"),
      icon: CircleDot,
      optionLabel: (status: (typeof machineStatusValues)[number]) =>
        tr(`machines.preset.${status}`),
    },
    module: {
      schema: z.array(z.string()),
      label: tr("machines.filter.module"),
      icon: Blocks,
      items: ["metrics", "apps", "runners", "ingress"].map((it) => ({
        value: it,
        label: it,
      })),
    },
    agent: {
      schema: z.array(z.string()),
      label: tr("machines.filter.agent"),
      icon: Bot,
      items: agentOptions,
      hidden: agentOptions.length === 0,
    },
    platform: {
      schema: z.array(z.string()),
      label: tr("machines.filter.platform"),
      icon: Server,
      items: [
        { value: "linux", label: "Linux" },
        { value: "darwin", label: "macOS" },
      ],
    },
    lent: {
      schema: z.array(z.string()),
      label: tr("machines.filter.lent"),
      icon: FolderOpen,
      items: lentOptions,
      hidden: lentOptions.length === 0,
    },
  } satisfies DataTableFilterFields;
  const presetIcons = {
    online: Power,
    offline: PowerOff,
    busy: Loader,
    upgrade: ArrowUpCircle,
    warnings: AlertTriangle,
  } as const;
  const presets = machineStatusValues.map((status) => ({
    key: status,
    label: tr(`machines.preset.${status}`),
    hint: tr(`machines.preset.${status}.hint`),
    icon: presetIcons[status],
    count: rows.filter((row) => MachineSummaryFormat.is(row, status)).length,
    tone:
      status === "warnings" || status === "offline"
        ? ("danger" as const)
        : ("default" as const),
    values: { status: [status] },
  }));

  if (!project) return null;

  const busy =
    reenrolAction.loading ||
    upgradeAction.loading ||
    cancelUpgradeAction.loading ||
    deleteAction.loading ||
    detachAction.loading;

  // Bulk actions (#Q5276): each touches the selected machines it fits,
  // names the rest in its confirm, and reports per machine.
  const names = (machines: MachineResource[]) =>
    machines.map((it) => it.slug).join(", ");
  const scope = (fit: MachineResource[], left: MachineResource[]) =>
    [
      tr("machines.bulk.touches", { args: [names(fit)] }),
      ...(left.length
        ? [tr("machines.bulk.leftOut", { args: [names(left)] })]
        : []),
    ].join(" ");
  const report = async (results: MachineBulkResult[]) => {
    await list.refetch();
    const failed = results.filter((it) => !it.ok);
    if (failed.length === 0) {
      toaster.success(
        tr("machines.bulk.done", { args: [String(results.length)] }),
      );
      return;
    }
    await dialog.alert({
      title: tr("machines.bulk.partial", {
        args: [String(results.length - failed.length), String(results.length)],
      }),
      description: results
        .map((it) =>
          it.ok
            ? tr("machines.bulk.ok", { args: [it.slug] })
            : `${it.slug}: ${it.error}`,
        )
        .join(" · "),
    });
  };
  const bulk = async (
    title: string,
    kind: MachineBulkKind,
    selected: MachineResource[],
    act: Parameters<typeof MachineBulk.run>[1],
    done: () => void,
    otherProjectId?: number,
  ) => {
    const { fit, left } = MachineBulk.split(
      selected,
      kind,
      otherProjectId,
      upgradingIds,
    );
    if (fit.length === 0) {
      toaster.info(tr("machines.bulk.none"));
      return;
    }
    const ok = await dialog.confirm({
      title,
      description: scope(fit, left),
      confirmLabel: tr("machines.bulk.confirm"),
    });
    if (!ok) return;
    const results = await MachineBulk.run(fit, act);
    done();
    await report(results);
  };
  const fitting = (kind: MachineBulkKind) => ({
    count: (selected: MachineResource[]) =>
      MachineBulk.split(selected, kind, undefined, upgradingIds).fit.length,
    visible: (selected: MachineResource[]) =>
      MachineBulk.split(selected, kind, undefined, upgradingIds).fit.length > 0,
  });
  const lendable = (selected: MachineResource[]) =>
    selected.some((it) => it.home && it.can.lend);
  const projectTitle = (id: number) =>
    overview?.projects.find((it) => it.id === id)?.title ??
    rows.flatMap((it) => it.summary?.lends ?? []).find((it) => it.id === id)
      ?.title ??
    `#${id}`;
  const bulkActions: Array<
    BulkAction<MachineResource> | BulkMenuAction<MachineResource>
  > = [
    {
      label: tr("machines.bulk.upgrade"),
      icon: ArrowUpCircle,
      ...fitting("upgrade"),
      onClick: (selected, ctx) =>
        bulk(
          tr("machines.bulk.upgrade"),
          "upgrade",
          selected,
          (machine, options) =>
            api
              .upgradeMachine(
                {
                  params: { projectId: project.id, machine: machine.id },
                  body: {},
                },
                options,
              )
              .then((queued) => {
                trackUpgrade(machine, queued);
                return queued;
              }),
          ctx.clearSelection,
        ),
    },
    {
      label: tr("machines.bulk.restart"),
      icon: RotateCw,
      ...fitting("restart"),
      onClick: (selected, ctx) =>
        bulk(
          tr("machines.bulk.restart"),
          "restart",
          selected,
          (machine, options) =>
            api.restartMachine(
              { params: { projectId: project.id, machine: machine.id } },
              options,
            ),
          ctx.clearSelection,
        ),
    },
    {
      label: tr("machines.bulk.lend"),
      icon: Share2,
      visible: lendable,
      items: () =>
        (overview?.projects ?? [])
          .filter((it) => it.id !== project.id)
          .map((target) => ({
            label: target.title,
            onClick: (selected, ctx) =>
              bulk(
                tr("machines.bulk.lendTo", { args: [target.title] }),
                "lend",
                selected,
                (machine, options) =>
                  api.lendMachine(
                    {
                      params: { projectId: project.id, machine: machine.id },
                      body: { projectId: target.id },
                    },
                    options,
                  ),
                ctx.clearSelection,
                target.id,
              ),
          })),
    },
    {
      label: tr("machines.bulk.unlend"),
      icon: Unlink,
      visible: (selected) =>
        selected.some(
          (it) =>
            it.home &&
            it.can.lend &&
            it.projectIds.some((id) => id !== project.id),
        ),
      items: () =>
        [
          ...new Set(
            rows
              .filter((it) => it.home)
              .flatMap((it) => it.projectIds)
              .filter((id) => id !== project.id),
          ),
        ].map((id) => ({
          label: projectTitle(id),
          onClick: (selected, ctx) =>
            bulk(
              tr("machines.bulk.unlendFrom", { args: [projectTitle(id)] }),
              "unlend",
              selected,
              (machine, options) =>
                api.unlendMachine(
                  {
                    params: {
                      projectId: project.id,
                      machine: machine.id,
                      otherProjectId: id,
                    },
                  },
                  options,
                ),
              ctx.clearSelection,
              id,
            ),
        })),
    },
    {
      label: tr("machines.bulk.config"),
      icon: SlidersHorizontal,
      ...fitting("config"),
      onClick: (selected, ctx) => {
        const { fit, left } = MachineBulk.split(selected, "config");
        setConfigFor({ fit, left, done: ctx.clearSelection });
      },
    },
  ];

  const rowActions = (
    machine: MachineResource,
  ): RowActionEntry<MachineResource>[] => {
    const actions: RowActionEntry<MachineResource>[] = [];
    if (machine.home && machine.can.update && machine.pendingUpgradeVersion) {
      actions.push({
        icon: XCircle,
        label: tr("machines.action.cancelUpgrade"),
        disabled: () => busy || cancelUpgradeAction.loading,
        onClick: () => void cancelUpgradeAction.run(machine),
      });
    }
    if (
      machine.home &&
      machine.can.update &&
      MachineUpgradeState.offered(machine)
    ) {
      actions.push({
        icon: ArrowUpCircle,
        label: tr("machines.action.upgrade", {
          args: [machine.targetVersion ?? ""],
        }),
        disabled: () => busy || Boolean(activeUpgrades[machine.id]),
        onClick: () => void upgradeAction.run(machine),
      });
    }
    if (machine.home && machine.can.update) {
      actions.push({
        icon: KeyRound,
        label: tr("machines.action.reenrol"),
        disabled: () => busy,
        onClick: () => void reenrolAction.run(machine),
      });
    }
    if (machine.home && machine.can.delete) {
      actions.push({
        icon: Trash2,
        label: tr("machines.action.delete"),
        destructive: true,
        disabled: () => busy,
        onClick: () => void deleteAction.run(machine),
      });
    }
    if (!machine.home && can("machine:lend")) {
      actions.push({
        icon: Unlink,
        label: tr("machines.action.detach"),
        destructive: true,
        disabled: () => busy,
        onClick: () => void detachAction.run(machine),
      });
    }
    return actions;
  };

  const hasAnyBulkAction = rows.some((row) => MachineBulk.hasAny(row));

  return (
    <div className="-m-4 flex min-h-0 flex-1 flex-col gap-4 md:-m-6">
      {install && (
        <SecretReveal
          secret={install}
          title={tr("machines.install.title")}
          copyLabel={tr("machines.install.copy")}
          doneLabel={tr("machines.install.done")}
          copiedMessage={tr("machines.toast.copied")}
          onDismiss={() => setInstall(undefined)}
        />
      )}
      <DataTable<MachineResource, typeof filterFields>
        className="min-h-0 flex-1"
        flat
        data={rows}
        filters={{
          fields: filterFields,
          fromQuery: true,
          presets: {
            items: presets,
            all: { label: tr("machines.preset.all") },
          },
        }}
        filter={(row, values) => MachineSummaryFormat.matches(row, values)}
        onRowClick={
          project.slug
            ? (row) =>
                void router.push("machineOverview", {
                  params: {
                    projectSlug: project.slug,
                    machineSlug: row.slug,
                  },
                })
            : undefined
        }
        loading={list.data === undefined}
        rowKey={(row) => row.id}
        defaultSize={100}
        persistenceKey={`lore.machines.${project.id}`}
        actions={[
          {
            icon: Plus,
            label: tr("machines.action.create"),
            disabled: busy || (!canCreate && !canLend),
            onClick: () => setAddOpen(true),
          },
        ]}
        toolbar={
          waiting > 0 ? (
            <Button
              variant="outlined"
              size="sm"
              className="gap-1.5"
              data-testid="machines-waiting"
              onClick={() =>
                void anyRouter.push("projectSettingsPromptJobs", {
                  params: { projectSlug: project.slug },
                  query: { status: "queued" },
                })
              }
            >
              <Hourglass className="size-3.5" aria-hidden />
              {tr("machines.waiting", { args: [String(waiting)] })}
            </Button>
          ) : undefined
        }
        emptyState={{ icon: Cpu, title: tr("machines.empty") }}
        rowActions={rowActions}
        bulkActions={hasAnyBulkAction ? bulkActions : undefined}
        isRowSelectable={(row) => MachineBulk.hasAny(row)}
        columns={{
          slug: {
            label: tr("machines.table.machine"),
            sortable: true,
            mobile: "title",
            cell: (row) => (
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="flex items-center gap-1.5">
                  <MachineSystemLogo
                    os={row.summary?.os}
                    platform={row.platform}
                    className="text-muted-foreground"
                  />
                  {/* The machine's console (#Q5091), under this project. */}
                  {project?.slug ? (
                    <Link
                      href={router.path("machineOverview", {
                        params: {
                          projectSlug: project.slug,
                          machineSlug: row.slug,
                        },
                      })}
                      className={cn(
                        textLinkUnderlineClassName,
                        "hover:text-foreground font-medium whitespace-nowrap",
                      )}
                      data-testid="machine-slug"
                      // Avoid double-navigating with the row's onRowClick.
                      onClick={(event) => event.stopPropagation()}
                    >
                      {row.slug}
                    </Link>
                  ) : (
                    <span
                      className="font-medium whitespace-nowrap"
                      data-testid="machine-slug"
                    >
                      {row.slug}
                    </span>
                  )}
                  {row.pendingUpgradeVersion && !row.pendingUpgradeAuto && (
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <Badge
                            variant="tint"
                            tone="warning"
                            className="h-4 px-1.5 text-[10px]"
                            data-testid="machine-upgrade-pending"
                          />
                        }
                      >
                        {tr("machines.state.upgradePending")}
                      </TooltipTrigger>
                      <TooltipContent>
                        {tr("machines.state.upgradePendingTooltip", {
                          args: [row.pendingUpgradeVersion],
                        })}
                      </TooltipContent>
                    </Tooltip>
                  )}
                  {!row.pendingUpgradeVersion && activeUpgrades[row.id] && (
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <Badge
                            variant="tint"
                            tone="info"
                            className="h-4 gap-1 px-1.5 text-[10px]"
                            data-testid="machine-upgrading"
                          />
                        }
                      >
                        <Loader2
                          className="size-2.5 animate-spin"
                          aria-hidden
                        />
                        {tr("machines.state.upgrading")}
                      </TooltipTrigger>
                      <TooltipContent>
                        {tr("machines.state.upgradingTooltip", {
                          args: [
                            activeUpgrades[row.id]?.targetVersion ??
                              row.targetVersion ??
                              "",
                          ],
                        })}
                      </TooltipContent>
                    </Tooltip>
                  )}
                  {!row.home && (
                    <Badge variant="outline" className="h-4 px-1.5 text-[10px]">
                      {tr("machines.lentBy", {
                        args: [row.homeProjectSlug ?? ""],
                      })}
                    </Badge>
                  )}
                </span>
                {/* Its Display name, stacked muted under the slug (#Q5525). */}
                {row.label && (
                  <span
                    className="text-muted-foreground truncate text-xs"
                    data-testid="machine-label"
                  >
                    {row.label}
                  </span>
                )}
              </span>
            ),
          },
          capacity: {
            label: tr("machines.table.capacity"),
            cell: (row) => {
              const compact = MachineSummaryFormat.capacityCompact(
                row.summary?.hardware,
              );
              const full = MachineSummaryFormat.capacity(row.summary?.hardware);
              if (!compact) return null;
              if (!full || full === compact) {
                return (
                  <span
                    className="text-muted-foreground text-xs whitespace-nowrap tabular-nums"
                    data-testid="machine-capacity"
                  >
                    {compact}
                  </span>
                );
              }
              return (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <span
                        className="text-muted-foreground text-xs whitespace-nowrap tabular-nums"
                        data-testid="machine-capacity"
                      />
                    }
                  >
                    {compact}
                  </TooltipTrigger>
                  <TooltipContent>{full}</TooltipContent>
                </Tooltip>
              );
            },
          },
          load: {
            label: tr("machines.table.load"),
            sortable: true,
            mobile: "body",
            sortValue: (row) => row.summary?.load?.cpu ?? -1,
            cell: (row) => (
              <MachineLoadCell machine={row} projectId={project.id} />
            ),
          },
          jobs: {
            label: tr("machines.table.jobs"),
            sortable: true,
            sortValue: (row) =>
              MachineSummaryFormat.jobsRank(row.summary?.jobs ?? null),
            cell: (row) => <MachineJobsCell jobs={row.summary?.jobs ?? null} />,
          },
          newRuns: {
            label: tr("machines.table.newRuns"),
            // Only a machine that runs jobs takes runs (#Q6754).
            cell: (row) =>
              row.newRuns && row.modules.includes("runners") ? (
                <MachineNewRunsSelect
                  // Keyed by its value, so a change from elsewhere redraws it.
                  key={`${row.id}:${row.newRuns}`}
                  projectId={project.id}
                  machine={{
                    id: row.id,
                    slug: row.slug,
                    newRuns: row.newRuns,
                  }}
                  canEdit={can("machine:update")}
                  onChanged={async () => {
                    await list.refetch();
                  }}
                />
              ) : null,
          },
          lends: {
            label: tr("machines.table.lends"),
            cell: (row) => (
              <MachineLendsCell lends={row.summary?.lends ?? []} />
            ),
          },
          platform: {
            label: tr("machines.table.platform"),
            defaultHidden: true,
            cell: (row) =>
              row.platform ? (
                <span className="flex items-center gap-1.5 text-xs">
                  <MachineSystemLogo
                    os={row.summary?.os}
                    platform={row.platform}
                    decorative
                  />
                  {MachineSystem.platformName(row.platform)}
                  {row.arch && (
                    <span className="text-muted-foreground">{row.arch}</span>
                  )}
                </span>
              ) : null,
          },
          memoryMax: {
            label: tr("machines.table.memoryMax"),
            defaultHidden: true,
            cell: (row) => {
              const jobs = row.summary?.jobs;
              if (!jobs) return null;
              const killedAt = jobs.lastMemoryKillAt;
              const recent =
                killedAt !== undefined &&
                dateTime.nowMillis() - Date.parse(killedAt) < 24 * 3600_000;
              return (
                <span
                  className={cn(
                    "font-mono text-xs",
                    recent && "text-danger-text font-semibold",
                  )}
                  title={recent ? tr("machines.memoryMax.killed") : undefined}
                  data-testid="machine-memory-max"
                  data-killed={recent ? "true" : undefined}
                >
                  {jobs.memoryMax}
                </span>
              );
            },
          },
          state: {
            label: tr("machines.table.state"),
            cell: (row) => {
              const checks =
                row.summary?.health.state === "unknown"
                  ? []
                  : (row.summary?.health.checks ?? []);
              return (
                <span className="inline-flex items-center gap-2 text-xs whitespace-nowrap">
                  <span
                    className="inline-flex items-center gap-1.5"
                    data-testid="machine-state"
                  >
                    <span
                      className={cn(
                        "size-1.5 shrink-0 rounded-full",
                        row.online
                          ? "bg-success"
                          : row.enrolled
                            ? "bg-danger"
                            : "bg-muted-foreground/50",
                      )}
                      aria-hidden
                    />
                    {tr(
                      row.online
                        ? "machines.state.online"
                        : row.enrolled
                          ? "machines.state.offline"
                          : "machines.state.waiting",
                    )}
                  </span>
                  {checks.length > 0 && (
                    <MachineAlertsBadge
                      machine={{
                        slug: row.slug,
                        label: row.label,
                      }}
                      checks={checks}
                    />
                  )}
                </span>
              );
            },
          },
          version: {
            label: tr("machines.table.version"),
            cell: (row) =>
              row.version ? (
                <span className="inline-flex items-center gap-1.5 font-mono text-xs whitespace-nowrap">
                  <span
                    className={cn(
                      row.summary?.version === "behind" && "text-warning-text",
                      row.summary?.version === "custom" &&
                        "text-violet-600 dark:text-violet-400",
                    )}
                    data-testid="machine-version"
                    data-state={row.summary?.version}
                  >
                    {row.version}
                  </span>
                  {row.upgradable &&
                    !row.pendingUpgradeVersion &&
                    !activeUpgrades[row.id] && (
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <span
                              className="text-warning-text inline-flex items-center"
                              data-testid="machine-upgradable"
                              aria-label={tr("machines.upgradable", {
                                args: [row.targetVersion ?? ""],
                              })}
                            />
                          }
                        >
                          <ArrowUpCircle className="size-3.5" />
                        </TooltipTrigger>
                        <TooltipContent>
                          {tr("machines.upgradable", {
                            args: [row.targetVersion ?? ""],
                          })}
                        </TooltipContent>
                      </Tooltip>
                    )}
                  <MachineUpgradeBadges machine={row} compact />
                </span>
              ) : null,
          },
          modules: {
            label: tr("machines.table.modules"),
            cell: (row) => (
              <span className="flex flex-nowrap items-center gap-1">
                {row.modules.map((module) => (
                  <MachineModuleBadge
                    key={module}
                    module={module}
                    compact
                    checks={
                      row.summary?.health.state === "unknown"
                        ? undefined
                        : row.summary?.health.checks
                    }
                  />
                ))}
                {row.ingress && row.ingress !== "none" && (
                  <MachineModuleBadge
                    module="ingress"
                    mode={row.ingress}
                    compact
                    checks={
                      row.summary?.health.state === "unknown"
                        ? undefined
                        : row.summary?.health.checks
                    }
                  />
                )}
              </span>
            ),
          },
          agents: {
            label: tr("machines.table.agents"),
            cell: (row) => (
              <MachineAgentsCell
                tools={
                  agentHosts.data?.items.find((it) => it.id === row.id)?.tools
                }
                installed={installedAgents}
              />
            ),
          },
          lastSeenAt: {
            label: tr("machines.table.lastSeen"),
            sortable: true,
            sortValue: (row) => row.lastSeenAt ?? "",
            cell: (row) =>
              row.lastSeenAt ? (
                <TimeAgo
                  value={row.lastSeenAt}
                  className="text-muted-foreground text-xs whitespace-nowrap"
                />
              ) : (
                <span className="text-muted-foreground text-xs whitespace-nowrap">
                  {tr("machines.neverSeen")}
                </span>
              ),
          },
        }}
      />
      <ProjectSettingsMachineAddDialog
        open={addOpen}
        onOpenChange={setAddOpen}
        projectId={project.id}
        canCreate={canCreate}
        canLend={canLend}
        onCreated={async (token) => {
          setInstall(line(token));
          await list.refetch();
        }}
        onBorrowed={async () => {
          await list.refetch();
        }}
      />
      <MachineBulkConfigDialog
        open={configFor !== undefined}
        onOpenChange={(next) => {
          if (!next) setConfigFor(undefined);
        }}
        description={configFor ? scope(configFor.fit, configFor.left) : ""}
        onSubmit={async (set) => {
          if (!configFor) return;
          const results = await MachineBulk.run(
            configFor.fit,
            (machine, options) =>
              api.patchMachineConfig(
                {
                  params: { projectId: project.id, machine: machine.id },
                  body: { set },
                },
                options,
              ),
          );
          configFor.done();
          await report(results);
        }}
      />
    </div>
  );
};

export default ProjectSettingsMachinesPage;
