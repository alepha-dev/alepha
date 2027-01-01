import { Badge, formatBytes, TimeAgo } from "@alepha/ui";
import {
  DataTable,
  type DataTableFilterFields,
  type RowActionEntry,
} from "@alepha/ui/table";
import { formatUptime, useRank } from "@lore/core/web";
import { DateTimeProvider } from "alepha/datetime";
import { useInject } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useQueryParams } from "alepha/react/router";
import {
  Box,
  ExternalLink,
  RotateCw,
  ScrollText,
  ShieldCheck,
  ShieldOff,
} from "lucide-react";

import type { StackEnvironmentResource } from "../../../../../api/schemas/stackEnvironmentResourceSchema.ts";
import StackServicePanel from "./StackServicePanel.tsx";
import {
  stackLastBackupAt,
  type StackServiceRow,
  stackServiceRows,
} from "./stackServiceRow.ts";
import { stackServicesQuerySchema } from "./stackServicesQuerySchema.ts";
import StackStatusDot from "./StackStatusDot.tsx";
import type { StackTarget } from "./stackTarget.ts";
import StackUnattached from "./StackUnattached.tsx";
import { useStackBackups } from "./useStackBackups.ts";
import { useStackServices } from "./useStackServices.ts";
import { useStackServiceState } from "./useStackServiceState.ts";
import { useStackServiceVerb } from "./useStackServiceVerb.ts";

export interface StackServicesTabProps {
  target: StackTarget;
  environment: StackEnvironmentResource;
  /** Where a service's variable leads: the Variables tab, on it. */
  variableHref: (name: string) => `/${string}`;
}

/**
 * The stack's services, one row each, with what the machine last reported
 * (#Q6640). A row opens everything about its service in a panel: what it is
 * made of, its addresses, its data, its logs and its backups.
 *
 * A figure has a column only when a service of the stack reports one. The
 * figures step aside while the panel is open, by the table's own width.
 */
const StackServicesTab = (props: StackServicesTabProps) => {
  const { tr } = useI18n();
  const { can } = useRank();
  const dateTime = useInject(DateTimeProvider);
  const { data, loading } = useStackServices(props.target);
  const { data: backups } = useStackBackups(props.target);
  const verb = useStackServiceVerb(props.target);
  const [query, setQuery] = useQueryParams(stackServicesQuerySchema, {
    format: "querystring",
  });

  const deployed = data?.deployed !== false;
  const stateOf = useStackServiceState(deployed);
  const canWrite = can("deploy:manage");
  const rows = stackServiceRows(data, backups);
  const open = rows.find((row) => row.name === query.service);
  const addressesOf = (row: StackServiceRow) =>
    (props.environment.addresses ?? []).filter((it) => it.service === row.name);
  const uptimeOf = (row: StackServiceRow) => {
    const at = row.service?.running ? row.service.startedAt : undefined;
    return at
      ? Math.max(0, (dateTime.nowMillis() - dateTime.of(at).valueOf()) / 1000)
      : undefined;
  };

  const filterFields = {
    search: { preset: "search" },
  } satisfies DataTableFilterFields;

  // The server refuses both for a service that nothing deployed.
  const idle = (row: StackServiceRow) => !deployed || !row.service;
  const rowActions = (
    row: StackServiceRow,
  ): RowActionEntry<StackServiceRow>[] => [
    {
      icon: ScrollText,
      label: tr("stacks.services.logs"),
      disabled: () => idle(row),
      onClick: () => setQuery({ service: row.name, section: "logs" }),
    },
    {
      icon: RotateCw,
      label: tr("stacks.services.restart"),
      disabled: () => idle(row) || verb.loading,
      onClick: () => void verb.run(row.name, "restart"),
    },
  ];

  return (
    <div className="flex min-h-0 flex-1" data-testid="stack-services">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {loading && !data ? null : (
          <DataTable<StackServiceRow, typeof filterFields>
            className="min-h-0 flex-1"
            flat
            // The services of one compose file: never a second page.
            pagination={false}
            data={rows}
            rowKey={(row) => row.name}
            persistenceKey="lor.stack-services"
            persist={{ filters: false }}
            priorityWidths={PRIORITY_WIDTHS}
            emptyState={{ icon: Box, title: tr("stacks.services.empty") }}
            noMatchState={{ title: tr("stacks.services.noMatch") }}
            filters={{ fields: filterFields }}
            filter={(row, values) => {
              const search = (values.search ?? "").toLowerCase();
              return (
                !search ||
                [
                  row.name,
                  row.service?.image,
                  row.service?.app,
                  ...addressesOf(row).map((it) => it.domain),
                ].some((it) => it?.toLowerCase().includes(search))
              );
            }}
            isRowActive={(row) => row.name === open?.name}
            onRowClick={(row) =>
              setQuery(row.name === open?.name ? {} : { service: row.name })
            }
            rowActions={canWrite ? rowActions : undefined}
            rowActionsDisplay="inline"
            columns={{
              name: {
                label: tr("stacks.services.col.service"),
                sortable: true,
                mobile: "title",
                cell: (row) => {
                  const state = stateOf(row);
                  return (
                    <span
                      className="flex min-w-0 items-center gap-3"
                      data-testid={`stack-service-${row.name}`}
                    >
                      <StackStatusDot
                        state={state.health}
                        label={state.label}
                      />
                      <span className="flex min-w-0 flex-col">
                        <span className="truncate font-medium">{row.name}</span>
                        <span className="text-muted-foreground truncate font-mono text-xs">
                          {row.service?.image ??
                            row.service?.app ??
                            state.label}
                        </span>
                      </span>
                      {deployed ? null : (
                        <Badge variant="outline">{state.label}</Badge>
                      )}
                    </span>
                  );
                },
              },
              address: {
                label: tr("stacks.col.address"),
                sortable: true,
                mobile: "body",
                priority: 2,
                sortValue: (row) => addressesOf(row)[0]?.domain,
                cell: (row) => {
                  const [first, ...others] = addressesOf(row);
                  if (!first) return null;
                  return (
                    <span className="text-muted-foreground inline-flex max-w-full items-center gap-2 text-xs">
                      <a
                        href={`https://${first.domain}`}
                        target="_blank"
                        rel="noopener noreferrer nofollow"
                        // The row opens the panel; this opens the address.
                        onClick={(event) => event.stopPropagation()}
                        className="hover:text-foreground inline-flex min-w-0 items-center gap-1 transition-colors"
                      >
                        <span className="truncate">{first.domain}</span>
                        <ExternalLink className="size-3 shrink-0" aria-hidden />
                      </a>
                      {others.length > 0 ? (
                        <span title={others.map((it) => it.domain).join(", ")}>
                          +{others.length}
                        </span>
                      ) : null}
                    </span>
                  );
                },
              },
              data: {
                label: tr("stacks.services.col.data"),
                sortable: true,
                mobile: "meta",
                priority: 3,
                sortValue: stackLastBackupAt,
                cell: (row) => {
                  const at = stackLastBackupAt(row);
                  if (row.uncovered.length > 0) {
                    return (
                      <Badge
                        variant="tint"
                        tone="danger"
                        title={row.uncovered.join(", ")}
                      >
                        <ShieldOff className="size-3" aria-hidden />
                        {tr("stacks.data.noBackup")}
                      </Badge>
                    );
                  }
                  if (row.backup?.instance?.backup?.state === "failing") {
                    return (
                      <Badge variant="tint" tone="danger">
                        <ShieldOff className="size-3" aria-hidden />
                        {tr("backup.state.failing")}
                      </Badge>
                    );
                  }
                  return at ? (
                    <span className="text-muted-foreground inline-flex items-center gap-1.5 text-xs whitespace-nowrap">
                      <ShieldCheck
                        className="text-success-text size-3.5"
                        aria-hidden
                      />
                      {tr("stacks.data.backedUp")}
                      <TimeAgo value={at} />
                    </span>
                  ) : null;
                },
              },
              ...(rows.some((it) => it.service?.memoryBytes !== undefined)
                ? {
                    memory: {
                      label: tr("stacks.services.col.memory"),
                      sortable: true,
                      mobile: "meta" as const,
                      align: "right" as const,
                      priority: 4,
                      sortValue: (row: StackServiceRow) =>
                        row.service?.memoryBytes,
                      cell: (row: StackServiceRow) =>
                        row.service?.memoryBytes === undefined ? null : (
                          <span className="text-xs tabular-nums">
                            {formatBytes(row.service.memoryBytes)}
                          </span>
                        ),
                    },
                  }
                : {}),
              ...(rows.some((it) => it.service?.restarts !== undefined)
                ? {
                    restarts: {
                      label: tr("stacks.services.col.restarts"),
                      sortable: true,
                      mobile: "hidden" as const,
                      align: "right" as const,
                      priority: 5,
                      sortValue: (row: StackServiceRow) =>
                        row.service?.restarts,
                      cell: (row: StackServiceRow) => (
                        <span className="text-muted-foreground text-xs tabular-nums">
                          {row.service?.restarts ?? ""}
                        </span>
                      ),
                    },
                  }
                : {}),
              ...(rows.some((it) => uptimeOf(it) !== undefined)
                ? {
                    uptime: {
                      label: tr("stacks.services.col.uptime"),
                      sortable: true,
                      mobile: "meta" as const,
                      align: "right" as const,
                      priority: 5,
                      sortValue: uptimeOf,
                      cell: (row: StackServiceRow) => {
                        const uptime = uptimeOf(row);
                        return uptime === undefined ? null : (
                          <span className="text-muted-foreground text-xs whitespace-nowrap tabular-nums">
                            {formatUptime(uptime)}
                          </span>
                        );
                      },
                    },
                  }
                : {}),
            }}
          />
        )}
        {data ? (
          <StackUnattached
            target={props.target}
            environment={props.environment}
            services={data}
          />
        ) : null}
      </div>
      {open ? (
        <StackServicePanel
          key={open.name}
          target={props.target}
          environment={props.environment}
          row={open}
          deployed={deployed}
          volumes={data?.volumes ?? []}
          uptime={uptimeOf(open)}
          section={query.section ?? "details"}
          onSection={(section) =>
            setQuery({
              service: open.name,
              section: section === "details" ? undefined : section,
            })
          }
          variableHref={props.variableHref}
          onClose={() => setQuery({})}
        />
      ) : null}
    </div>
  );
};

export default StackServicesTab;

/**
 * Beside the open panel the table keeps the name, the address and the data;
 * alone on the page it has room for the figures too.
 */
const PRIORITY_WIDTHS = { 2: 440, 3: 600, 4: 760, 5: 860 };
