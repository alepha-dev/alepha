import {
  Badge,
  cn,
  TimeAgo,
  textLinkUnderlineClassName,
  useDialog,
  useToast,
} from "@alepha/ui";
import { DataTable, type RowActionEntry } from "@alepha/ui/table";
import { useAction, useClient, useQuery, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link, useRouter } from "alepha/react/router";
import { ArrowUpCircle, Cpu, KeyRound, Plus, Star, Trash2 } from "lucide-react";
import { useState } from "react";

import type { ProjectMachineController } from "../../../../../api/controllers/ProjectMachineController.ts";
import type { MachineResource } from "../../../../../api/schemas/machineResourceSchema.ts";
import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";
import { type I18n } from "../../../services/I18n.ts";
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
 *
 * The Default badge marks the machine a run that names none takes, and Make
 * default sets it (#Q5266), on any machine of the project that runs jobs,
 * held or borrowed.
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

  const defaultAction = useAction<[machine: MachineResource], void>(
    {
      handler: async (_ctx, machine) => {
        if (!project) return;
        await api.setDefaultMachine({
          params: { projectId: project.id, machine: machine.id },
        });
        await list.refetch();
        toaster.success(tr("machines.toast.default", { args: [machine.slug] }));
      },
    },
    [api, project, list, toaster, tr],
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

  if (!project) return null;

  const busy =
    createAction.loading ||
    reenrolAction.loading ||
    upgradeAction.loading ||
    upgradeAllAction.loading ||
    defaultAction.loading ||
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
    // The project's own setting, so its rank decides, home or borrowed.
    if (
      can("machine:update") &&
      !machine.default &&
      machine.modules.includes("runners")
    ) {
      actions.push({
        icon: Star,
        label: tr("machines.action.default"),
        disabled: () => busy,
        onClick: () => void defaultAction.run(machine),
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
      <DataTable<MachineResource>
        className="min-h-0 flex-1"
        flat
        data={list.data?.items ?? []}
        loading={list.data === undefined}
        rowKey={(row) => row.id}
        defaultSize={100}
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
                  >
                    {row.slug}
                  </Link>
                ) : (
                  <span className="font-medium" data-testid="machine-slug">
                    {row.slug}
                  </span>
                )}
                {row.default && (
                  <Badge variant="secondary" data-testid="machine-default">
                    {tr("machines.default")}
                  </Badge>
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
                  {row.version}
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
                  <Badge key={module} variant="secondary">
                    {module}
                  </Badge>
                ))}
                {row.ingress && row.ingress !== "none" && (
                  <Badge variant="outline" data-testid="machine-ingress">
                    {row.ingress}
                  </Badge>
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
    </div>
  );
};

export default ProjectSettingsMachinesPage;
