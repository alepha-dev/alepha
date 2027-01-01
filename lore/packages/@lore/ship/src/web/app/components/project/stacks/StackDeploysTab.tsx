import { TimeAgo } from "@alepha/ui";
import {
  DataTable,
  type DataTableFilterFields,
  type RowActionEntry,
} from "@alepha/ui/table";
import { useRank } from "@lore/core/web";
import { z } from "alepha";
import { useI18n } from "alepha/react/i18n";
import { useQueryParams } from "alepha/react/router";
import { CircleDot, FileUp, Rocket, Undo2 } from "lucide-react";

import StackDeployPanel from "./StackDeployPanel.tsx";
import { type StackDeployRow, stackDeployRows } from "./stackDeployRow.ts";
import { stackDeploysQuerySchema } from "./stackDeploysQuerySchema.ts";
import StackDeployStatus from "./StackDeployStatus.tsx";
import type { StackTarget } from "./stackTarget.ts";
import { useStackDeploy } from "./useStackDeploy.ts";
import { useStackDeployChanges } from "./useStackDeployChanges.ts";
import { useStackDeployments } from "./useStackDeployments.ts";
import { useStackRevisions } from "./useStackRevisions.ts";
import { useStackRollback } from "./useStackRollback.ts";

export interface StackDeploysTabProps {
  target: StackTarget;
  /** The environment's label, for the rollback's question. */
  label: string;
  /** The revision that runs. */
  applied?: number;
  /** Whether the environment, or its stack, names a machine. */
  hasMachine: boolean;
}

/**
 * The environment's deploys, newest first, and the revisions it never
 * deployed, in one table (#Q6641). A row opens its error, its compose file
 * compared with another revision's, and the one verb its revision takes.
 */
const StackDeploysTab = (props: StackDeploysTabProps) => {
  const { tr } = useI18n();
  const { can } = useRank();
  const { items, loading, inFlight, live, deployedRevisions } =
    useStackDeployments(props.target);
  const { revisions, loading: loadingRevisions } = useStackRevisions(
    props.target,
  );
  const deploy = useStackDeploy(props.target.projectId);
  const rollback = useStackRollback(props.target, props.label);
  const changesOf = useStackDeployChanges();
  const [query, setQuery] = useQueryParams(stackDeploysQuerySchema, {
    format: "querystring",
  });

  const rows = stackDeployRows({
    deploys: items,
    revisions,
    live,
    applied: props.applied,
    deployedRevisions,
  });
  const open = query.deploy
    ? rows.find((row) => row.id === query.deploy)
    : query.revision
      ? (rows.find((row) => row.id === `revision-${query.revision}`) ??
        rows.find((row) => String(row.revision) === query.revision))
      : undefined;

  const busy = deploy.loading || rollback.loading;
  const blocked = busy || Boolean(inFlight) || !props.hasMachine;

  const filterFields = {
    search: { preset: "search" },
    status: {
      schema: z.string(),
      label: tr("stacks.deploys.col.status"),
      icon: CircleDot,
      items: [
        { value: "live", label: tr("stacks.deploys.status.live") },
        { value: "succeeded", label: tr("stacks.deploys.status.succeeded") },
        { value: "failed", label: tr("stacks.deploys.status.failed") },
        { value: "none", label: tr("stacks.services.notDeployed") },
      ],
      control: { clearLabel: tr("stacks.deploys.filter.all") },
    },
  } satisfies DataTableFilterFields;

  // The way back, and the way forward to what never ran here. The revision
  // that runs is sent again from the header, or from its panel.
  const rowActions = (row: StackDeployRow): RowActionEntry<StackDeployRow>[] =>
    row.status === "failed" || row.revision === props.applied
      ? []
      : props.applied !== undefined && row.revision < props.applied
        ? [
            {
              icon: Undo2,
              label: tr("stacks.rollback"),
              disabled: () => blocked,
              onClick: () => void rollback.run(row.revision),
            },
          ]
        : [
            {
              icon: Rocket,
              label: tr("stacks.deploys.deploy", {
                args: [String(row.revision)],
              }),
              disabled: () => blocked,
              onClick: () => void deploy.run(props.target, row.revision),
            },
          ];

  return (
    <div className="flex min-h-0 flex-1" data-testid="stack-deploys">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {(loading && items.length === 0) || loadingRevisions ? null : (
          <DataTable<StackDeployRow, typeof filterFields>
            className="min-h-0 flex-1"
            flat
            data={rows}
            rowKey={(row) => row.id}
            persistenceKey="lor.stack-deploys"
            persist={{ filters: false }}
            emptyState={{ icon: FileUp, title: tr("stacks.revisions.empty") }}
            noMatchState={{ title: tr("stacks.deploys.noMatch") }}
            filters={{ fields: filterFields }}
            filter={(row, values) => {
              const search = (values.search ?? "").toLowerCase();
              if (values.status && row.status !== values.status) {
                return false;
              }
              return (
                !search ||
                [
                  tr("stacks.revision.number", {
                    args: [String(row.revision)],
                  }),
                  row.deploy?.error,
                  changesOf(row),
                ].some((it) => it?.toLowerCase().includes(search))
              );
            }}
            isRowActive={(row) => row.id === open?.id}
            onRowClick={(row) =>
              setQuery(
                row.id === open?.id
                  ? {}
                  : row.deploy
                    ? { deploy: row.id }
                    : { revision: String(row.revision) },
              )
            }
            rowActions={can("deploy:manage") ? rowActions : undefined}
            rowActionsDisplay="inline"
            columns={{
              revision: {
                label: tr("stacks.deploys.col.revision"),
                sortable: true,
                mobile: "title",
                cell: (row) => (
                  <span
                    className="font-medium whitespace-nowrap"
                    data-testid={
                      row.deploy ? "stack-deploy-row" : "stack-revision-row"
                    }
                  >
                    {tr("stacks.revision.number", {
                      args: [String(row.revision)],
                    })}
                  </span>
                ),
              },
              status: {
                label: tr("stacks.deploys.col.status"),
                mobile: "badge",
                cell: (row) => <StackDeployStatus row={row} />,
              },
              changes: {
                label: tr("stacks.deploys.col.changes"),
                mobile: "body",
                priority: 3,
                cell: (row) => {
                  const text = row.deploy?.error ?? changesOf(row);
                  return text ? (
                    <span
                      className="text-muted-foreground block truncate text-xs"
                      title={text}
                    >
                      {text}
                    </span>
                  ) : null;
                },
              },
              at: {
                label: tr("stacks.deploys.col.when"),
                sortable: true,
                mobile: "meta",
                cell: (row) =>
                  row.at ? (
                    <span className="text-muted-foreground text-xs whitespace-nowrap">
                      <TimeAgo value={row.at} />
                    </span>
                  ) : null,
              },
            }}
          />
        )}
      </div>
      {open ? (
        <StackDeployPanel
          key={open.id}
          target={props.target}
          row={open}
          revisions={revisions}
          applied={props.applied}
          blocked={blocked}
          deploying={deploy.loading}
          rollingBack={rollback.loading}
          onDeploy={() => void deploy.run(props.target, open.revision)}
          onRollback={() => void rollback.run(open.revision)}
          onClose={() => setQuery({})}
        />
      ) : null}
    </div>
  );
};

export default StackDeploysTab;
