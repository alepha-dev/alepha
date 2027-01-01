import { Badge, Button, TimeAgo } from "@alepha/ui";
import {
  DataTable,
  type DataTableFilterFields,
  type RowActionEntry,
} from "@alepha/ui/table";
import { useRank } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { useQueryParams } from "alepha/react/router";
import { FileUp, KeyRound, Lock, Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";

import type { StackVariableResource } from "../../../../../api/schemas/stackVariableResourceSchema.ts";
import type { StackTarget } from "./stackTarget.ts";
import StackVariablePanel from "./StackVariablePanel.tsx";
import StackVariablesImport from "./StackVariablesImport.tsx";
import { stackVariablesQuerySchema } from "./stackVariablesQuerySchema.ts";
import { useStackVariableRemove } from "./useStackVariableRemove.ts";
import { useStackVariables } from "./useStackVariables.ts";

export interface StackVariablesTabProps {
  target: StackTarget;
  /** The newest revision, which is what asks for a variable. */
  latestRevision?: number;
  serviceHref: (service: string) => string;
}

interface StackVariableRow {
  key: string;
  services: string[];
  updatedAt?: string;
  variable?: StackVariableResource;
}

/**
 * The environment's variables, write-only like an app's Environment tab
 * (#Q6642): a name, a short prefix of a long value, the services that read it.
 * What the newest revision requires and nobody set comes first, since a
 * deploy is refused until it is.
 */
const StackVariablesTab = (props: StackVariablesTabProps) => {
  const { tr } = useI18n();
  const { can } = useRank();
  const { items, used, missing } = useStackVariables(props.target);
  const remove = useStackVariableRemove(props.target);
  const [query, setQuery] = useQueryParams(stackVariablesQuerySchema, {
    format: "querystring",
  });
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);

  const canWrite = can("deploy:manage");
  const servicesOf = (name: string) =>
    used.find((it) => it.name === name)?.services ?? [];
  const rows: StackVariableRow[] = [
    ...missing.map((it) => ({ key: it.name, services: it.services })),
    ...(items ?? []).map((variable) => ({
      key: variable.key,
      services: servicesOf(variable.key),
      updatedAt: variable.updatedAt,
      variable,
    })),
  ];

  // A service's panel leads here for any variable it reads, set or not.
  const open = adding
    ? undefined
    : (rows.find((row) => row.key === query.variable)?.key ??
      used.find((it) => it.name === query.variable)?.name);
  const close = () => {
    setAdding(false);
    setQuery({});
  };
  const show = (name: string) => {
    setAdding(false);
    setQuery({ variable: name });
  };
  const removeOne = async (name: string) => {
    const removed = await remove.run(name);
    if (removed.ok && removed.value && name === open) {
      close();
    }
  };

  const filterFields = {
    search: { preset: "search" },
  } satisfies DataTableFilterFields;

  const rowActions = (
    row: StackVariableRow,
  ): RowActionEntry<StackVariableRow>[] => [
    {
      icon: Pencil,
      label: tr("stacks.variables.edit"),
      onClick: () => show(row.key),
    },
    ...(row.variable
      ? [
          {
            icon: Trash2,
            label: tr("stacks.variables.remove"),
            destructive: true,
            disabled: () => remove.loading,
            onClick: () => void removeOne(row.key),
          },
        ]
      : []),
  ];

  return (
    <div className="flex min-h-0 flex-1" data-testid="stack-variables">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {items ? (
          <DataTable<StackVariableRow, typeof filterFields>
            className="min-h-0 flex-1"
            flat
            data={rows}
            rowKey={(row) => row.key}
            persistenceKey="lor.stack-variables"
            persist={{ filters: false }}
            // An environment holds at most 200: one list, no pager.
            pagination={false}
            hideColumnPicker
            hideActionsMenu
            emptyState={{
              icon: KeyRound,
              title: tr("stacks.variables.empty"),
            }}
            noMatchState={{ title: tr("stacks.variables.noMatch") }}
            filters={{ fields: filterFields }}
            filter={(row, values) => {
              const search = (values.search ?? "").toLowerCase();
              return [row.key, ...row.services].some((it) =>
                it.toLowerCase().includes(search),
              );
            }}
            toolbar={
              canWrite ? (
                <div className="flex items-center gap-2">
                  <Button
                    variant="outlined"
                    size="sm"
                    onClick={() => setImporting(true)}
                    data-testid="stack-variables-import"
                  >
                    <FileUp className="size-4" aria-hidden />
                    {tr("app.environment.import")}
                  </Button>
                  <Button
                    variant="outlined"
                    size="sm"
                    onClick={() => setAdding(true)}
                    data-testid="stack-variable-add"
                  >
                    <Plus className="size-4" aria-hidden />
                    {tr("stacks.variables.add")}
                  </Button>
                </div>
              ) : undefined
            }
            isRowActive={(row) => row.key === open}
            onRowClick={(row) => (row.key === open ? close() : show(row.key))}
            rowActions={canWrite ? rowActions : undefined}
            rowActionsDisplay="inline"
            columns={{
              key: {
                label: tr("stacks.variables.key"),
                sortable: true,
                mobile: "title",
                cell: (row) => (
                  <span
                    className="font-mono text-xs font-medium break-all"
                    data-testid={
                      row.variable
                        ? "stack-variable-row"
                        : "stack-variable-missing"
                    }
                  >
                    {row.key}
                  </span>
                ),
              },
              value: {
                label: tr("stacks.variables.value"),
                mobile: "badge",
                cell: (row) =>
                  row.variable ? (
                    <span className="text-muted-foreground flex items-center gap-2 text-xs">
                      <Lock
                        className="size-3.5"
                        aria-label={tr("app.environment.encrypted")}
                      />
                      {row.variable.generated ? (
                        tr("stacks.variables.generated")
                      ) : (
                        <span className="font-mono" aria-hidden>
                          {`${row.variable.valuePrefix ?? ""}••••••••`}
                        </span>
                      )}
                    </span>
                  ) : (
                    <Badge variant="tint" tone="warning">
                      {tr("stacks.variables.requiredBy", {
                        args: [String(props.latestRevision ?? "")],
                      })}
                    </Badge>
                  ),
              },
              services: {
                label: tr("stacks.variables.usedBy"),
                mobile: "body",
                priority: 3,
                cell: (row) => (
                  <span className="text-muted-foreground block truncate text-xs">
                    {row.services.join(", ")}
                  </span>
                ),
              },
              updatedAt: {
                label: tr("stacks.variables.set"),
                sortable: true,
                mobile: "meta",
                cell: (row) =>
                  row.updatedAt ? (
                    <span className="text-muted-foreground text-xs whitespace-nowrap">
                      <TimeAgo value={row.updatedAt} />
                    </span>
                  ) : null,
              },
            }}
          />
        ) : null}
      </div>
      {open !== undefined || (adding && canWrite) ? (
        <StackVariablePanel
          key={open ?? ""}
          target={props.target}
          name={open}
          variable={items?.find((it) => it.key === open)}
          services={open ? servicesOf(open) : []}
          serviceHref={props.serviceHref}
          missing={missing.some((it) => it.name === open)}
          removing={remove.loading}
          onSaved={show}
          onRemove={() => open && void removeOne(open)}
          onClose={close}
        />
      ) : null}
      {canWrite ? (
        <StackVariablesImport
          open={importing}
          onOpenChange={setImporting}
          target={props.target}
          taken={(items ?? []).map((it) => it.key)}
        />
      ) : null}
    </div>
  );
};

export default StackVariablesTab;
