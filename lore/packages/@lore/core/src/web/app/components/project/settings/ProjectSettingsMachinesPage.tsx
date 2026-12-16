import {
  Badge,
  cn,
  TimeAgo,
  textLinkUnderlineClassName,
  useDialog,
  useToast,
} from "@alepha/ui";
import {
  DataTable,
  type DataTableFilterFields,
  type RowActionEntry,
} from "@alepha/ui/table";
import { z } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import {
  useAction,
  useClient,
  useInject,
  useQuery,
  useStore,
} from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link, useRouter } from "alepha/react/router";
import {
  AlertTriangle,
  Apple,
  ArrowUpCircle,
  Blocks,
  Bot,
  CircleDot,
  Cpu,
  FolderOpen,
  KeyRound,
  Loader,
  Plus,
  Power,
  PowerOff,
  Server,
  Trash2,
} from "lucide-react";
import { useState } from "react";

import type { ProjectMachineController } from "../../../../../api/controllers/ProjectMachineController.ts";
import type { MachineResource } from "../../../../../api/schemas/machineResourceSchema.ts";
import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";
import { type I18n } from "../../../services/I18n.ts";
import MachineJobsCell from "../../machine/MachineJobsCell.tsx";
import MachineLendsCell from "../../machine/MachineLendsCell.tsx";
import MachineLoadCell from "../../machine/MachineLoadCell.tsx";
import MachineModuleBadge from "../../machine/MachineModuleBadge.tsx";
import MachinePanel from "../../machine/MachinePanel.tsx";
import {
  MachineSummaryFormat,
  machineStatusValues,
} from "../../machine/machineSummaryFormat.ts";
import TokenReveal from "../../shared/TokenReveal.tsx";
import { useRank } from "../../shared/useRank.ts";

const INSTALL_URL = "https://alepha.dev/bay/install.sh";

/**
 * The project's machines (#Q4951, epic #E205): the computers running the
 * TypeScript Bay it holds or borrows, beside Hosts, which stays for the Go
 * Bay until #E207 removes it.
 *
 * Enrolling one shows the one command to run on it, with its one-time token,
 * once. A row says whether it is connected, which Bay it runs and which this
 * Lore installs, its modules and its ingress; Upgrade and Upgrade all queue
 * the `upgrade` command, refused by the server for an offline machine or a
 * downgrade. A borrowed machine is managed from its home project.
 */
const ProjectSettingsMachinesPage = () => {
  const { tr } = useI18n<I18n, "en">();
  const { can } = useRank();
  const toaster = useToast();
  const dialog = useDialog();
  const api = useClient<ProjectMachineController>();
  const [project] = useStore(currentProjectAtom);
  const router = useRouter();
  const [install, setInstall] = useState<string | undefined>();
  // The machine the side panel is open on (#Q5277), one at a time.
  const [open, setOpen] = useState<string | undefined>();
  const dateTime = useInject(DateTimeProvider);

  const list = useQuery(
    {
      enabled: project !== undefined,
      key: ["project-machines", project?.id],
      handler: () =>
        api.listMachines({ params: { projectId: project?.id as number } }),
    },
    [api, project?.id],
  );

  const line = (token: string) =>
    `curl -sSL ${INSTALL_URL} | sudo LORE_URL=${window.location.origin} LORE_TOKEN=${token} sh`;

  const createAction = useAction<[], void>(
    {
      handler: async () => {
        if (!project) return;
        const slug = await dialog.prompt({
          title: tr("machines.create.title"),
          label: tr("machines.create.label"),
          placeholder: "ovh-2",
          confirmLabel: tr("machines.create.confirm"),
          validate: (value) =>
            /^[a-z0-9][a-z0-9-]{0,63}$/i.test(value.trim())
              ? null
              : tr("machines.create.invalid"),
        });
        if (!slug) return;
        const minted = await api.createMachine({
          params: { projectId: project.id },
          body: { slug: slug.trim() },
        });
        setInstall(line(minted.enrolmentToken));
        await list.refetch();
      },
    },
    [api, project, dialog, list, tr],
  );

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
        if (!project) return;
        const queued = await api.upgradeMachine({
          params: { projectId: project.id, machine: machine.id },
          body: {},
        });
        toaster.success(
          tr("machines.toast.upgrading", {
            args: [machine.slug, queued.version],
          }),
        );
      },
    },
    [api, project, toaster, tr],
  );

  const upgradeAllAction = useAction<[], void>(
    {
      handler: async () => {
        if (!project) return;
        const result = await api.upgradeAllMachines({
          params: { projectId: project.id },
        });
        toaster.success(
          tr("machines.toast.upgradingAll", {
            args: [String(result.queued.length), String(result.skipped.length)],
          }),
        );
      },
    },
    [api, project, toaster, tr],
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

  const rows = list.data?.items ?? [];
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
    createAction.loading ||
    reenrolAction.loading ||
    upgradeAction.loading ||
    upgradeAllAction.loading ||
    deleteAction.loading;

  const rowActions = (
    machine: MachineResource,
  ): RowActionEntry<MachineResource>[] => {
    const actions: RowActionEntry<MachineResource>[] = [];
    if (machine.can.update && machine.upgradable) {
      actions.push({
        icon: ArrowUpCircle,
        label: tr("machines.action.upgrade", {
          args: [machine.targetVersion ?? ""],
        }),
        disabled: () => busy,
        onClick: () => void upgradeAction.run(machine),
      });
    }
    if (machine.can.update) {
      actions.push({
        icon: KeyRound,
        label: tr("machines.action.reenrol"),
        disabled: () => busy,
        onClick: () => void reenrolAction.run(machine),
      });
    }
    if (machine.can.delete) {
      actions.push({
        icon: Trash2,
        label: tr("machines.action.delete"),
        destructive: true,
        disabled: () => busy,
        onClick: () => void deleteAction.run(machine),
      });
    }
    return actions;
  };

  return (
    <div className="-m-4 flex min-h-0 flex-1 flex-col gap-4 md:-m-6">
      {install && (
        <TokenReveal
          token={install}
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
        onRowClick={(row) => setOpen(row.id)}
        isRowActive={(row) => row.id === open}
        loading={list.data === undefined}
        rowKey={(row) => row.id}
        defaultSize={100}
        persistenceKey={`lore.machines.${project.id}`}
        actions={[
          {
            icon: ArrowUpCircle,
            label: tr("machines.action.upgradeAll"),
            disabled:
              busy ||
              !can("machine:update") ||
              !(list.data?.items ?? []).some((it) => it.upgradable),
            onClick: () => void upgradeAllAction.run(),
          },
          {
            icon: Plus,
            label: tr("machines.action.create"),
            primary: true,
            disabled: busy || !can("machine:create"),
            onClick: () => void createAction.run(),
          },
        ]}
        emptyState={{ icon: Cpu, title: tr("machines.empty") }}
        rowActions={rowActions}
        columns={{
          slug: {
            label: tr("machines.table.machine"),
            sortable: true,
            cell: (row) => (
              <span className="flex items-center gap-2">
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
                      "hover:text-foreground font-medium",
                    )}
                    data-testid="machine-slug"
                    // The machine's page, not the side panel.
                    onClick={(event) => event.stopPropagation()}
                  >
                    {row.slug}
                  </Link>
                ) : (
                  <span className="font-medium" data-testid="machine-slug">
                    {row.slug}
                  </span>
                )}
                {!row.home && (
                  <Badge variant="outline">
                    {tr("machines.lentBy", {
                      args: [row.homeProjectSlug ?? ""],
                    })}
                  </Badge>
                )}
              </span>
            ),
          },
          capacity: {
            label: tr("machines.table.capacity"),
            cell: (row) => (
              <span
                className="text-muted-foreground text-xs whitespace-nowrap"
                data-testid="machine-capacity"
              >
                {MachineSummaryFormat.capacity(row.summary?.hardware)}
              </span>
            ),
          },
          load: {
            label: tr("machines.table.load"),
            sortable: true,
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
                  {row.platform === "darwin" ? (
                    <Apple className="size-3.5" />
                  ) : (
                    <Server className="size-3.5" />
                  )}
                  {row.platform === "darwin"
                    ? "macOS"
                    : row.platform === "linux"
                      ? "Linux"
                      : row.platform}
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
            cell: (row) => (
              <Badge
                variant="tint"
                tone={
                  row.online ? "success" : row.enrolled ? "danger" : "neutral"
                }
                data-testid="machine-state"
              >
                {tr(
                  row.online
                    ? "machines.state.online"
                    : row.enrolled
                      ? "machines.state.offline"
                      : "machines.state.waiting",
                )}
              </Badge>
            ),
          },
          version: {
            label: tr("machines.table.version"),
            cell: (row) =>
              row.version ? (
                <span className="flex items-center gap-2 font-mono text-xs">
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
                  {row.upgradable && (
                    <Badge
                      variant="tint"
                      tone="warning"
                      data-testid="machine-upgradable"
                    >
                      {tr("machines.upgradable", {
                        args: [row.targetVersion ?? ""],
                      })}
                    </Badge>
                  )}
                </span>
              ) : null,
          },
          modules: {
            label: tr("machines.table.modules"),
            cell: (row) => (
              <span className="flex flex-wrap gap-1.5">
                {row.modules.map((module) => (
                  <MachineModuleBadge
                    key={module}
                    module={module}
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
          lastSeenAt: {
            label: tr("machines.table.lastSeen"),
            sortable: true,
            sortValue: (row) => row.lastSeenAt ?? "",
            cell: (row) =>
              row.lastSeenAt ? (
                <TimeAgo
                  value={row.lastSeenAt}
                  className="text-muted-foreground text-xs"
                />
              ) : (
                <span className="text-muted-foreground text-xs">
                  {tr("machines.neverSeen")}
                </span>
              ),
          },
        }}
      />
      <MachinePanel
        {...(rows.find((it) => it.id === open)
          ? { machine: rows.find((it) => it.id === open) }
          : {})}
        project={{
          id: project.id,
          title: project.title,
          slug: project.slug ?? "",
        }}
        onClose={() => setOpen(undefined)}
      />
    </div>
  );
};

export default ProjectSettingsMachinesPage;
