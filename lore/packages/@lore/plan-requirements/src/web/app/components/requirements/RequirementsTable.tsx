import { Control } from "@alepha/ui/form";
import {
  DataTable,
  type DataTableFilterFields,
  type DataTableStatCard,
  readPersisted,
  type SortState,
  type TableAction,
} from "@alepha/ui/table";
import { formatReference, PinnedPromptsButton } from "@lore/core/web";
import { useReleaseLabel } from "@lore/plan/web";
import { z } from "alepha";
import type { FormModel } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import {
  ChevronsUp,
  CircleDot,
  ClipboardCheck,
  Flag,
  Layers,
  Shapes,
} from "lucide-react";
import { useState } from "react";

import {
  REQUIREMENT_PRIORITIES,
  REQUIREMENT_STATUSES,
  REQUIREMENT_TYPES,
  worstRequirementStatus,
} from "../../../../api/requirementOrder.ts";
import type { RequirementFilter } from "../../../../api/schemas/requirementFilterSchema.ts";
import type { RequirementOverview } from "../../../../api/schemas/requirementOverviewSchema.ts";
import type { RequirementPriority } from "../../../../api/schemas/requirementPrioritySchema.ts";
import type { RequirementRow } from "../../../../api/schemas/requirementRowSchema.ts";
import type { RequirementStatus } from "../../../../api/schemas/requirementStatusSchema.ts";
import type { RequirementType } from "../../../../api/schemas/requirementTypeSchema.ts";
import type { RequirementFilterValues } from "./requirementFilterValues.ts";
import {
  REQUIREMENT_PRIORITY_LABEL_KEYS,
  REQUIREMENT_STATUS_LABEL_KEYS,
  REQUIREMENT_TYPE_LABEL_KEYS,
} from "./requirementLabels.ts";
import RequirementPriorityBadge from "./RequirementPriorityBadge.tsx";
import RequirementStatusBadge from "./RequirementStatusBadge.tsx";
import RequirementStatusBar from "./RequirementStatusBar.tsx";
import RequirementStatusChips from "./RequirementStatusChips.tsx";
import { REQUIREMENT_PAGE, useRequirementRows } from "./useRequirementRows.ts";

export interface RequirementsTableProps {
  projectId: number;
  /**
   * The groups and the counters, and whether their first read is in flight.
   */
  overview: { loading: boolean; data?: RequirementOverview };
  /**
   * What the overview was read with: the rows are read with it too.
   */
  filter: RequirementFilter;
  onFilterChange: (values: RequirementFilterValues) => void;
  releases: Array<{ id: number; tag?: string; title?: string }>;
  grouping: FormModel<RequirementGroupingForm>;
  selected?: number;
  onSelect: (number: number) => void;
  /**
   * The toolbar's own buttons: New requirement.
   */
  actions: TableAction[];
}

/**
 * The Requirements page's List (#E264): the groups first, each with its count,
 * its statuses and what it has passed, and a group's rows once it is open, 50
 * at a time. A project or a filter keeping {@link REQUIREMENT_PAGE} rows or
 * fewer opens every group. Sorting, search and filters run on the server.
 */
const RequirementsTable = (props: RequirementsTableProps) => {
  const { tr } = useI18n();
  const releaseLabel = useReleaseLabel();
  const { groupBy } = props.filter;
  const persistenceKey = `lore.requirements.${props.projectId}`;
  // The rows arrive in the server's order, so the page holds the sort the
  // table restores from the same key.
  const [sort, setSort] = useState<SortState | null>(
    () => readPersisted<SortState>(persistenceKey, "sort") ?? DEFAULT_SORT,
  );
  const [folding, setFolding] = useState<Folding>();
  const [sizes, setSizes] = useState<Record<string, number>>({});

  const overview = props.overview.data;
  const groups = overview?.groups ?? [];
  const small = (overview?.matching ?? 0) <= REQUIREMENT_PAGE;
  // Folding is remembered for one grouping, folded or open by default.
  const mode = `${groupBy}:${small}`;
  const kept = folding?.mode === mode ? folding : undefined;
  const everyKey =
    small || groupBy === "none" ? groups.map((it) => it.key) : [];
  const expanded = kept?.expanded ?? new Set(everyKey);
  // A group folded again keeps its rows: opening it once more reads nothing.
  const read = kept?.read ?? expanded;
  const rows = useRequirementRows(props.projectId, {
    ...props.filter,
    sort: sort
      ? `${sort.direction === "desc" ? "-" : ""}${sort.field}`
      : undefined,
    groups: groups
      .filter((it) => read.has(it.key))
      .map((it) => ({ key: it.key, size: sizes[it.key] ?? REQUIREMENT_PAGE })),
  });
  const known = new Map(groups.map((it) => [it.key, it]));
  // Rows still on screen from the previous grouping or filters are not drawn
  // under a group that no longer exists.
  const data = rows.flatMap((it) =>
    known.has(it.key) ? it.rows.filter((row) => row.group === it.key) : [],
  );

  const fields = {
    search: { preset: "search" },
    status: {
      schema: z.array(z.string()),
      label: tr("requirements.requirement.col.status"),
      icon: CircleDot,
      items: REQUIREMENT_STATUSES.map((value) => ({
        value,
        label: tr(REQUIREMENT_STATUS_LABEL_KEYS[value]),
      })),
    },
    type: {
      schema: z.array(z.string()),
      label: tr("requirements.requirement.field.type"),
      icon: Shapes,
      items: REQUIREMENT_TYPES.map((value) => ({
        value,
        label: tr(REQUIREMENT_TYPE_LABEL_KEYS[value]),
      })),
      control: { clearLabel: tr("requirements.requirement.filter.anyType") },
    },
    priority: {
      schema: z.array(z.string()),
      label: tr("requirements.requirement.field.priority"),
      icon: ChevronsUp,
      items: REQUIREMENT_PRIORITIES.map((value) => ({
        value,
        label: tr(REQUIREMENT_PRIORITY_LABEL_KEYS[value]),
      })),
      control: {
        clearLabel: tr("requirements.requirement.filter.anyPriority"),
      },
    },
    verifiedBy: {
      schema: z.enum(["usecases", "metric", "none"]),
      label: tr("requirements.requirement.verifiedByFilter"),
      icon: ClipboardCheck,
      items: [
        {
          value: "usecases",
          label: tr("requirements.requirement.filter.useCases"),
        },
        {
          value: "metric",
          label: tr("requirements.requirement.filter.metric"),
        },
        { value: "none", label: tr("requirements.requirement.filter.nothing") },
      ],
      control: {
        clearLabel: tr("requirements.requirement.filter.anyVerification"),
      },
    },
    release: {
      schema: z.string(),
      label: tr("requirements.requirement.release"),
      icon: Flag,
      items: props.releases.map((r) => ({
        value: String(r.id),
        label: releaseLabel(r),
      })),
      control: {
        clearLabel: tr("requirements.requirement.filter.allReleases"),
      },
    },
  } satisfies DataTableFilterFields;

  // Counters that are also quick filters, one per status.
  const total = overview?.total ?? 0;
  const cards: DataTableStatCard[] = [
    {
      label: tr(
        total === 1
          ? "requirements.requirement.counter.all.one"
          : "requirements.requirement.counter.all",
      ),
      value: String(total),
      // The way back to every requirement from the status counters (#Q3974).
      filter: { status: undefined },
    },
    ...REQUIREMENT_STATUSES.map((status) => {
      const count = overview?.statuses[status] ?? 0;
      return {
        label: tr(REQUIREMENT_STATUS_LABEL_KEYS[status]),
        value: String(count),
        tone:
          status === "verified"
            ? ("success" as const)
            : status === "failing" && count > 0
              ? ("danger" as const)
              : status === "not_covered" && count > 0
                ? ("warning" as const)
                : undefined,
        filter: { status: [status] },
      };
    }),
  ];

  const groupLabel = (key: string): string =>
    groupBy === "none"
      ? tr("requirements.requirement.group.all")
      : groupBy === "chapter"
        ? key || tr("requirements.requirement.noChapter")
        : groupBy === "priority"
          ? tr(REQUIREMENT_PRIORITY_LABEL_KEYS[key as RequirementPriority])
          : groupBy === "status"
            ? tr(REQUIREMENT_STATUS_LABEL_KEYS[key as RequirementStatus])
            : tr(REQUIREMENT_TYPE_LABEL_KEYS[key as RequirementType]);

  const groupCells = (key: string) => {
    const group = known.get(key);
    if (!group) return {};
    const worst = worstRequirementStatus(group.statuses);
    return {
      type: <RequirementStatusBar counts={group.statuses} />,
      verifiedBy: (
        <span className="text-muted-foreground text-xs">
          {group.criteria > 0
            ? tr("requirements.requirement.passed", {
                args: [String(group.passed), String(group.criteria)],
              })
            : null}
        </span>
      ),
      status: (
        <RequirementStatusBadge status={worst} count={group.statuses[worst]} />
      ),
    };
  };

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      data-testid="requirements-table"
    >
      <DataTable<RequirementRow, typeof fields>
        flat
        className="min-h-0 flex-1"
        persistenceKey={persistenceKey}
        data={data}
        // Skeleton rows until the first read settles, not the empty state
        // (#Q4806).
        query={props.overview}
        pagination={false}
        rowKey={(row) => String(row.id)}
        filters={{
          fields,
          onChange: (next) =>
            props.onFilterChange(next as RequirementFilterValues),
        }}
        // Filtered and sorted by the server: the table changes nothing.
        filter={() => true}
        summary={{ cards }}
        groupBy={{
          key: (row) => row.group,
          label: groupLabel,
          groups,
          expanded,
          onExpandedChange: (next) =>
            setFolding({
              mode,
              expanded: next,
              read: new Set([...read, ...next]),
            }),
          cells: groupCells,
          onLoadMore: (key) =>
            setSizes((previous) => ({
              ...previous,
              [key]: (previous[key] ?? REQUIREMENT_PAGE) + REQUIREMENT_PAGE,
            })),
        }}
        defaultSort={DEFAULT_SORT}
        onSortChange={setSort}
        onRowClick={(row) => props.onSelect(row.number)}
        actions={props.actions}
        // The requirement the detail pane shows.
        isRowActive={(row) => row.number === props.selected}
        emptyState={{ title: tr("requirements.requirement.empty") }}
        noMatchState={{ title: tr("requirements.requirement.emptyFilter") }}
        toolbar={
          <div className="flex items-center gap-2">
            {/* The prompts pinned on the Requirement list (#Q4752):
                `import-specification`, whose run dialog asks the folio. */}
            <PinnedPromptsButton
              page="requirements"
              size="icon-lg"
              // The open requirement's panel tells the spotlight its page, as
              // the feedback list leaves it to its item.
              publish={false}
            />
            <div className="w-40">
              <Control
                input={props.grouping.input.group}
                label=""
                select
                icon={Layers}
                aria-label={tr("requirements.usecase.groupBy")}
                items={GROUPINGS.map((it) => ({
                  value: it,
                  label: tr(GROUPING_LABEL_KEYS[it]),
                }))}
              />
            </div>
          </div>
        }
        columns={{
          requirement: {
            label: tr("requirements.requirement.col.requirement"),
            sortable: true,
            sortValue: serverOrder,
            mobile: "title",
            // Takes what the other columns leave, folded or open.
            className: "w-full whitespace-normal",
            cell: (row) => (
              <span data-testid="requirement-row" className="line-clamp-2">
                <span className="font-semibold">
                  {formatReference("requirement", row.number)}
                </span>{" "}
                {row.statement}
                {row.paragraph ? (
                  <span className="text-muted-foreground text-xs">
                    {" "}
                    §{row.paragraph}
                  </span>
                ) : null}
              </span>
            ),
          },
          type: {
            label: tr("requirements.requirement.field.type"),
            sortable: true,
            sortValue: serverOrder,
            className: "min-w-28",
            cell: (row) => tr(REQUIREMENT_TYPE_LABEL_KEYS[row.type]),
          },
          priority: {
            label: tr("requirements.requirement.field.priority"),
            sortable: true,
            sortValue: serverOrder,
            mobile: "badge",
            className: "min-w-24",
            cell: (row) => <RequirementPriorityBadge priority={row.priority} />,
          },
          release: {
            label: tr("requirements.requirement.release"),
            sortable: true,
            sortValue: serverOrder,
            className: "min-w-24",
            cell: (row) =>
              row.targetRelease ? (
                <span>
                  {row.targetRelease.tag ?? row.targetRelease.title}{" "}
                  <span className="text-muted-foreground text-xs">
                    {tr(
                      row.targetRelease.mode === "auto"
                        ? "requirements.requirement.release.autoShort"
                        : "requirements.requirement.release.byHandShort",
                    )}
                  </span>
                </span>
              ) : (
                "-"
              ),
          },
          verifiedBy: {
            label: tr("requirements.requirement.col.verifiedBy"),
            className: "min-w-48",
            cell: (row) =>
              row.metric ? (
                tr("requirements.requirement.metric")
              ) : row.useCases.length ? (
                <span>
                  {tr(
                    row.useCases.length === 1
                      ? "requirements.requirement.useCases.one"
                      : "requirements.requirement.useCases",
                    { args: [String(row.useCases.length)] },
                  )}{" "}
                  <span className="text-muted-foreground ms-1 text-xs">
                    {tr("requirements.requirement.passed", {
                      args: [String(row.passed), String(row.criteria)],
                    })}
                  </span>
                </span>
              ) : (
                "-"
              ),
          },
          status: {
            label: tr("requirements.requirement.col.status"),
            sortable: true,
            sortValue: serverOrder,
            mobile: "badge",
            className: "min-w-36",
            cell: (row) => <RequirementStatusChips requirement={row} />,
          },
        }}
      />
    </div>
  );
};

export default RequirementsTable;

const GROUPINGS = ["chapter", "priority", "status", "type", "none"] as const;

/**
 * The page's Group by control.
 */
export const requirementGroupingFormSchema = z.object({
  group: z.enum(GROUPINGS),
});

export type RequirementGroupingForm = typeof requirementGroupingFormSchema;

interface Folding {
  mode: string;
  expanded: ReadonlySet<string>;
  read: ReadonlySet<string>;
}

const DEFAULT_SORT: SortState = { field: "requirement", direction: "asc" };

/**
 * Equal for every row: the sort is stable, so the rows stay as the server
 * ordered them.
 */
const serverOrder = () => 0;

const GROUPING_LABEL_KEYS = {
  chapter: "requirements.requirement.groupBy.chapter",
  priority: "requirements.requirement.field.priority",
  status: "requirements.requirement.col.status",
  type: "requirements.requirement.field.type",
  none: "requirements.usecase.groupBy.none",
} as const;
