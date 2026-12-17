import { Badge } from "@alepha/ui";
import { AccountPage } from "@alepha/ui/account";
import {
  DataTable,
  type DataTableFilterFields,
  type DataTableFilterValues,
} from "@alepha/ui/table";
import { type Page, z } from "alepha";
import { useI18n } from "alepha/react/i18n";
import { CircleDot, Terminal } from "lucide-react";

import {
  HOST_COMMAND_KINDS,
  HOST_COMMAND_STATUSES,
} from "../../../../api/schemas/hostCommandValues.ts";
import type { MachineCommandResource } from "../../../../api/schemas/machineResourceSchema.ts";
import type { I18n } from "../../services/I18n.ts";
import { useMachine } from "./useMachine.ts";

/**
 * A machine's Commands tab (#Q5091): what was asked of it (deploys,
 * backups, upgrades, jobs), newest first, and what became of each, as the
 * machine acknowledged it. Narrowed by kind, status, day and words of the
 * reason, paged on the server past any count (#Q5214); a link carrying
 * `?kind=deploy&status=failed` opens on those rows.
 */
const MachineCommands = () => {
  const { tr, l } = useI18n<I18n, "en">();
  const { api, project, slug } = useMachine();

  const filterFields = {
    search: { preset: "search" },
    kind: {
      schema: z.array(z.string()),
      label: tr("machine.commands.col.kind"),
      icon: Terminal,
      mode: "default",
      items: HOST_COMMAND_KINDS.map((kind) => ({ label: kind, value: kind })),
      control: { clearLabel: tr("machine.commands.filter.allKinds") },
    },
    status: {
      schema: z.array(z.string()),
      label: tr("machine.commands.col.status"),
      icon: CircleDot,
      mode: "default",
      items: HOST_COMMAND_STATUSES.map((status) => ({
        label: status,
        value: status,
      })),
      control: { clearLabel: tr("machine.commands.filter.allStatuses") },
    },
    createdAt: {
      schema: z.dateRange(),
      label: tr("machine.commands.col.when"),
      placeholder: tr("machine.commands.filter.anyDate"),
      mode: "default",
    },
  } satisfies DataTableFilterFields;

  const fetchCommands = async ({
    page,
    size,
    filters,
  }: {
    page: number;
    size: number;
    filters?: DataTableFilterValues<typeof filterFields>;
  }): Promise<Page<MachineCommandResource>> => {
    if (!project || !slug) {
      return pageOf([], 0, page, size);
    }
    const { items, total } = await api.listMachineCommands({
      params: { projectId: project.id, machine: slug },
      query: {
        limit: size,
        offset: page * size,
        // Comma-joined, and left out when empty: an empty list is no filter.
        kind: filters?.kind?.length ? filters.kind.join(",") : undefined,
        status: filters?.status?.length ? filters.status.join(",") : undefined,
        createdAt:
          filters?.createdAt?.length === 2 ? filters.createdAt : undefined,
        search: filters?.search?.trim() || undefined,
      },
    });
    return pageOf(items, total, page, size);
  };

  if (!project || !slug) {
    return null;
  }

  return (
    <AccountPage variant="table">
      <DataTable<MachineCommandResource, typeof filterFields>
        // A machine renamed is another list: its key follows the slug.
        key={slug}
        className="min-h-0 flex-1"
        fetch={fetchCommands}
        filters={{
          fields: filterFields,
          // Read once on arrival, never written back: the toolbar's Share
          // item is the write side (#156).
          fromQuery: true,
        }}
        emptyState={{
          title: tr("machine.commands.empty"),
          description: tr("machine.commands.empty.description"),
        }}
        columns={{
          createdAt: {
            label: tr("machine.commands.col.when"),
            mobile: "meta",
            cell: (command) => (
              <span className="text-muted-foreground text-xs whitespace-nowrap">
                {l(command.createdAt, { date: "lll" })}
              </span>
            ),
          },
          kind: {
            label: tr("machine.commands.col.kind"),
            mobile: "title",
            cell: (command) => (
              <span className="text-sm font-medium">{command.kind}</span>
            ),
          },
          status: {
            label: tr("machine.commands.col.status"),
            mobile: "badge",
            cell: (command) => (
              <span className="flex items-center gap-1.5">
                <Badge
                  variant={
                    command.status === "failed"
                      ? "destructive"
                      : command.status === "done"
                        ? "secondary"
                        : "outline"
                  }
                >
                  {command.status}
                </Badge>
                {command.step && (
                  <span className="text-muted-foreground text-xs">
                    {command.step}
                  </span>
                )}
              </span>
            ),
          },
          error: {
            label: tr("machine.commands.col.reason"),
            mobile: "body",
            cell: (command) =>
              command.error ? (
                <span className="text-muted-foreground font-mono text-xs">
                  {command.error}
                </span>
              ) : null,
          },
        }}
      />
    </AccountPage>
  );
};

export default MachineCommands;

/**
 * The page `DataTable` reads, from one answer of `listMachineCommands`.
 */
const pageOf = (
  items: MachineCommandResource[],
  total: number,
  page: number,
  size: number,
): Page<MachineCommandResource> => {
  const totalPages = Math.max(1, Math.ceil(total / size));
  return {
    content: items,
    page: {
      number: page,
      size,
      offset: page * size,
      numberOfElements: items.length,
      totalElements: total,
      totalPages,
      isEmpty: items.length === 0,
      isFirst: page === 0,
      isLast: page >= totalPages - 1,
    },
  };
};
