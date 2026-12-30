import { Badge, Button, TimeAgo } from "@alepha/ui";
import {
  DataTable,
  type DataTableFilterFields,
  type RowActionEntry,
} from "@alepha/ui/table";
import { useRank } from "@lore/core/web";
import { z } from "alepha";
import { useI18n } from "alepha/react/i18n";
import { Link, useRouter } from "alepha/react/router";
import {
  Box,
  ExternalLink,
  FileUp,
  Plus,
  RotateCw,
  Server,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import { useState } from "react";

import type { StackEnvironmentResource } from "../../../../../api/schemas/stackEnvironmentResourceSchema.ts";
import type { StackResource } from "../../../../../api/schemas/stackResourceSchema.ts";
import StackCreateDialog from "./StackCreateDialog.tsx";
import StackEnvironmentAddDialog from "./StackEnvironmentAddDialog.tsx";
import { stackHealth } from "./stackHealth.ts";
import { stackLabel } from "./stackLabel.ts";
import { stackPath } from "./stackPath.ts";
import StackRevisionUploadDialog from "./StackRevisionUploadDialog.tsx";
import StackServiceBars from "./StackServiceBars.tsx";
import StackStatusDot from "./StackStatusDot.tsx";
import { useDeleteStackEnvironment } from "./useDeleteStackEnvironment.ts";
import { useProjectStacks } from "./useProjectStacks.ts";
import { useStackDeploy } from "./useStackDeploy.ts";

/**
 * One line of the list: an environment of a stack, or a stack that has none.
 */
interface StackRow {
  id: string;
  label: string;
  stack: StackResource;
  environment?: StackEnvironmentResource;
}

/**
 * The project's stacks, one row per environment, the way the Apps page has
 * one row per deployed copy (#Q6638): `crm-production` and `crm-staging` are
 * two rows, each opening its page from anywhere on it. The stack they share
 * is never a group nor a column.
 *
 * A stack with no environment keeps a row under its bare name, so that it can
 * be given one or deleted: nothing else shows it.
 */
const ProjectStacks = () => {
  const { tr } = useI18n();
  const { can } = useRank();
  const router = useRouter();
  const { project, stacks, machines, loading, error } = useProjectStacks();
  const deploy = useStackDeploy(project?.id);
  const remove = useDeleteStackEnvironment(project?.id);
  const [open, setOpen] = useState<
    | { kind: "create" }
    | { kind: "environment" | "revision"; stack: StackResource }
    | undefined
  >();
  const canWrite = can("deploy:manage");

  if (!project) {
    return null;
  }
  const slug = project.slug ?? String(project.id);
  const busy = deploy.loading || remove.loading;

  const rows = stacks.flatMap((stack): StackRow[] =>
    stack.environments.length === 0
      ? [{ id: stack.id, label: stackLabel(stack.name), stack }]
      : stack.environments.map((environment) => ({
          id: environment.id,
          label: stackLabel(stack.name, environment.env),
          stack,
          environment,
        })),
  );
  // An environment's own machine, else the stack's default.
  const machineIdOf = (row: StackRow) =>
    row.environment?.machineId ?? row.stack.machineId;
  const machineOf = (row: StackRow) =>
    machines.find((machine) => machine.id === machineIdOf(row))?.slug;
  const behindOf = (row: StackRow) =>
    row.environment?.revision && row.stack.latestRevision
      ? row.stack.latestRevision - row.environment.revision
      : 0;
  const hrefOf = (row: StackRow) =>
    row.environment
      ? stackPath(slug, row.stack.name, row.environment.env)
      : undefined;
  const openRow = (row: StackRow) => {
    const href = hrefOf(row);
    if (href) {
      void router.push(href);
    } else if (canWrite) {
      setOpen({ kind: "environment", stack: row.stack });
    }
  };

  const hostOptions = machines.map((machine) => ({
    value: machine.id,
    label: machine.slug,
  }));
  const filterFields = {
    search: { preset: "search" },
    host: {
      schema: z.string(),
      label: tr("stacks.col.host"),
      icon: Server,
      items: hostOptions,
      hidden: hostOptions.length <= 1,
      control: { clearLabel: tr("stacks.filter.allHosts") },
    },
  } satisfies DataTableFilterFields;

  const rowActions = (row: StackRow): RowActionEntry<StackRow>[] => {
    const { stack, environment } = row;
    const applied = environment?.revision;
    const newest = stack.latestRevision;
    return [
      ...(environment && newest
        ? [
            {
              icon: RotateCw,
              label:
                applied === newest
                  ? tr("stacks.deploys.redeploy")
                  : tr("stacks.deploys.deploy", { args: [String(newest)] }),
              disabled: () => busy || !machineIdOf(row),
              onClick: () =>
                void deploy.run(
                  {
                    projectId: project.id,
                    stackId: stack.id,
                    environmentId: environment.id,
                  },
                  newest,
                ),
            },
          ]
        : []),
      ...(environment
        ? []
        : [
            {
              icon: Plus,
              label: tr("stacks.environment.add"),
              onClick: () => setOpen({ kind: "environment", stack }),
            },
          ]),
      {
        icon: FileUp,
        label: tr("stacks.revision.upload.title"),
        onClick: () => setOpen({ kind: "revision", stack }),
      },
      {
        icon: Trash2,
        label: tr("stacks.delete"),
        destructive: true,
        disabled: () => busy,
        onClick: () => void remove.run(stack, environment?.env),
      },
    ];
  };

  // A failed read is not "no stack yet", which would invite to create one.
  if (error && stacks.length === 0) {
    return (
      <div
        className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-8 text-center"
        data-testid="project-stacks"
      >
        <TriangleAlert className="text-muted-foreground size-5" />
        <span className="text-sm font-medium">{tr("stacks.unavailable")}</span>
      </div>
    );
  }

  return (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
      data-testid="project-stacks"
    >
      {loading && stacks.length === 0 ? null : (
        <DataTable<StackRow, typeof filterFields>
          flat
          className="min-h-0 flex-1"
          data={rows}
          rowKey={(row) => row.id}
          persistenceKey={`lor.stack-rows.${project.id}`}
          persist={{ filters: false }}
          emptyState={{
            icon: Box,
            title: tr("stacks.empty"),
            description: tr("stacks.empty.description"),
            action: canWrite ? (
              <Button onClick={() => setOpen({ kind: "create" })}>
                <Plus className="size-4" />
                {tr("stacks.create")}
              </Button>
            ) : undefined,
          }}
          noMatchState={{
            title: tr("stacks.noMatch"),
            description: tr("stacks.noMatch.description"),
          }}
          actions={
            canWrite
              ? [
                  {
                    icon: Plus,
                    label: tr("stacks.create"),
                    onClick: () => setOpen({ kind: "create" }),
                  },
                ]
              : []
          }
          defaultSort={{ field: "label", direction: "asc" }}
          filters={{ fields: filterFields }}
          filter={(row, values) => {
            const search = (values.search ?? "").toLowerCase();
            if (
              search &&
              !row.label.toLowerCase().includes(search) &&
              !row.environment?.addresses?.some((it) =>
                it.domain.toLowerCase().includes(search),
              )
            ) {
              return false;
            }
            return !values.host || machineIdOf(row) === values.host;
          }}
          onRowClick={openRow}
          rowActions={canWrite ? rowActions : undefined}
          columns={{
            label: {
              label: tr("stacks.col.name"),
              sortable: true,
              mobile: "title",
              cell: (row) => {
                const href = hrefOf(row);
                const health = stackHealth(row.environment?.serviceStates);
                return (
                  <span
                    className="flex min-w-0 items-center gap-2.5"
                    data-testid={`stack-row-${row.label}`}
                  >
                    <StackStatusDot
                      state={health}
                      label={
                        health === "running"
                          ? tr("stacks.health.running")
                          : health === "degraded"
                            ? tr("stacks.health.degraded")
                            : tr("stacks.health.none")
                      }
                    />
                    {href ? (
                      <Link href={href} className="truncate font-medium">
                        {row.label}
                      </Link>
                    ) : (
                      <span className="truncate font-medium">{row.label}</span>
                    )}
                  </span>
                );
              },
            },
            services: {
              label: tr("stacks.col.services"),
              sortable: true,
              mobile: "meta",
              priority: 2,
              sortValue: (row) => row.environment?.serviceStates?.length,
              cell: (row) =>
                row.environment?.serviceStates?.length ? (
                  <StackServiceBars services={row.environment.serviceStates} />
                ) : null,
            },
            revision: {
              label: tr("stacks.col.revision"),
              sortable: true,
              mobile: "meta",
              priority: 3,
              sortValue: (row) => row.environment?.revision,
              cell: (row) => {
                const behind = behindOf(row);
                return (
                  <span className="inline-flex items-center gap-1.5">
                    {row.environment?.revision ? (
                      <span className="font-mono text-xs">
                        {row.environment.revision}
                      </span>
                    ) : (
                      <span className="text-muted-foreground text-xs">
                        {row.environment
                          ? tr("stacks.revision.none")
                          : tr("stacks.environment.none")}
                      </span>
                    )}
                    {behind > 0 ? (
                      <Badge variant="outline" className="shrink-0 text-xs">
                        {tr("stacks.revision.behind", {
                          args: [String(behind)],
                        })}
                      </Badge>
                    ) : null}
                  </span>
                );
              },
            },
            address: {
              label: tr("stacks.col.address"),
              sortable: true,
              mobile: "body",
              priority: 4,
              sortValue: (row) => row.environment?.addresses?.[0]?.domain,
              cell: (row) => {
                const addresses = row.environment?.addresses ?? [];
                const first = addresses[0];
                if (!first) return null;
                return (
                  <span className="text-muted-foreground inline-flex max-w-full items-center gap-2 text-xs">
                    <a
                      href={`https://${first.domain}`}
                      target="_blank"
                      rel="noopener noreferrer nofollow"
                      // The row opens the stack; this opens what it serves.
                      onClick={(event) => event.stopPropagation()}
                      className="hover:text-foreground inline-flex min-w-0 items-center gap-1 transition-colors"
                    >
                      <span className="truncate">{first.domain}</span>
                      <ExternalLink className="size-3 shrink-0" aria-hidden />
                    </a>
                    {addresses.length > 1 ? (
                      <span
                        title={addresses
                          .slice(1)
                          .map((it) => it.domain)
                          .join(", ")}
                      >
                        +{addresses.length - 1}
                      </span>
                    ) : null}
                  </span>
                );
              },
            },
            host: {
              label: tr("stacks.col.deploysTo"),
              sortable: true,
              mobile: "meta",
              priority: 5,
              sortValue: machineOf,
              cell: (row) => (
                <span className="text-muted-foreground text-xs">
                  {machineOf(row) ??
                    (machineIdOf(row) ? "" : tr("stacks.host.unset"))}
                </span>
              ),
            },
            lastDeploy: {
              label: tr("stacks.col.lastDeploy"),
              sortable: true,
              mobile: "meta",
              priority: 3,
              sortValue: (row) =>
                row.environment?.lastDeploy?.finishedAt ??
                row.environment?.lastDeploy?.createdAt,
              cell: (row) => {
                const last = row.environment?.lastDeploy;
                if (!last) return null;
                return (
                  <span className="text-muted-foreground inline-flex items-center gap-1.5 text-xs whitespace-nowrap">
                    {last.status === "failed" ? (
                      <span className="text-danger-text">
                        {tr("stacks.deploys.status.failed")}
                      </span>
                    ) : null}
                    <TimeAgo value={last.finishedAt ?? last.createdAt} />
                  </span>
                );
              },
            },
          }}
        />
      )}
      {open?.kind === "create" && (
        <StackCreateDialog
          onOpenChange={(next) => !next && setOpen(undefined)}
          projectId={project.id}
          projectSlug={slug}
          names={stacks.map((stack) => stack.name)}
          machines={machines}
          onCreated={({ stack, env }) =>
            void router.push(stackPath(slug, stack, env))
          }
        />
      )}
      {open?.kind === "environment" && (
        <StackEnvironmentAddDialog
          onOpenChange={(next) => !next && setOpen(undefined)}
          projectId={project.id}
          stackId={open.stack.id}
          stackName={open.stack.name}
        />
      )}
      {open?.kind === "revision" && (
        <StackRevisionUploadDialog
          onOpenChange={(next) => !next && setOpen(undefined)}
          projectId={project.id}
          stackId={open.stack.id}
          stackName={open.stack.name}
        />
      )}
    </div>
  );
};

export default ProjectStacks;
