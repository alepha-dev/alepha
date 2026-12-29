import { Button, Segmented, Skeleton } from "@alepha/ui";
import { formatReference } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { ChevronRight } from "lucide-react";
import { Fragment, useState } from "react";

import type { RequirementFilter } from "../../../../api/schemas/requirementFilterSchema.ts";
import type { RequirementOverview } from "../../../../api/schemas/requirementOverviewSchema.ts";
import {
  REQUIREMENT_PAGE,
  useRequirementRows,
} from "../requirements/useRequirementRows.ts";
import ReferenceLink from "../shared/ReferenceLink.tsx";
import type { MatrixAxis } from "./matrixAxis.ts";
import MatrixCellButton from "./MatrixCellButton.tsx";
import MatrixRequirementRow from "./MatrixRequirementRow.tsx";
import { MATRIX_TINT } from "./matrixTint.ts";

export interface TraceabilityMatrixProps {
  projectId: number;
  /**
   * Read by chapter: the cells come with the groups.
   */
  overview?: RequirementOverview;
  /**
   * What the overview was read with: the opened chapters are read with it too.
   */
  filter: RequirementFilter;
  selected?: number;
  onSelect: (number: number) => void;
}

/**
 * The traceability matrix (#E153, #E264): the chapters by the epics covering
 * them, or by the personas they concern. A cell counts requirements and takes
 * the colour of the worst one; None is what no epic or persona has. A cell
 * opens its chapter on what it counts, the chapter's name on all of it.
 *
 * It draws a cell per chapter and column, never one per requirement and use
 * case: that grid was 99% empty on a large project and froze the page
 * (#Q6529).
 */
const TraceabilityMatrix = (props: TraceabilityMatrixProps) => {
  const { tr } = useI18n();
  const [axis, setAxis] = useState<MatrixAxis>("epic");
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [cell, setCell] = useState<{ key: string; number: number }>();
  const [sizes, setSizes] = useState<Record<string, number>>({});
  const groups = props.overview?.groups ?? [];
  const opened = groups.filter((it) => open.has(it.key));
  const rows = useRequirementRows(props.projectId, {
    ...props.filter,
    sort: "requirement",
    groups: opened.map(({ key }) => ({
      key,
      size: sizes[key] ?? REQUIREMENT_PAGE,
      ...(cell?.key === key ? { [axis]: cell.number } : {}),
    })),
  });

  const columns: Array<{ number: number; title?: string }> = [
    ...(axis === "epic"
      ? (props.overview?.epics ?? [])
      : (props.overview?.personas ?? []).map((it) => ({
          number: it.number,
          title: it.name,
        }))),
    { number: 0 },
  ];
  const span = columns.length + 1;
  const chapter = (key: string) =>
    key || tr("requirements.requirement.noChapter");
  const heading = (number: number) =>
    number === 0
      ? tr("requirements.trace.col.none")
      : formatReference(axis, number);

  const toggleChapter = (key: string) => {
    if (cell?.key === key) setCell(undefined);
    const next = new Set(open);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setOpen(next);
  };
  const toggleCell = (key: string, number: number) => {
    if (cell?.key === key && cell.number === number) {
      setCell(undefined);
      setOpen(new Set());
      return;
    }
    setCell({ key, number });
    setOpen(new Set([key]));
  };

  return (
    // The matrix fills its box and its table is the one scroll area, both
    // ways, with the header row and the first column pinned.
    <div
      className="flex min-h-0 flex-1 flex-col gap-3"
      data-testid="traceability-matrix"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Segmented
          size="sm"
          value={axis}
          onChange={(value) => {
            setAxis(value as MatrixAxis);
            setCell(undefined);
          }}
          options={[
            { value: "epic", label: tr("requirements.trace.view.epic") },
            { value: "persona", label: tr("requirements.trace.view.persona") },
          ]}
        />
        <span className="text-muted-foreground flex flex-wrap items-center gap-3 text-xs">
          {LEGEND.map((status) => (
            <span key={status} className="flex items-center gap-1">
              <span
                className={`size-5 rounded border ${MATRIX_TINT[status]}`}
              />
              {tr(LEGEND_LABEL_KEYS[status])}
            </span>
          ))}
        </span>
      </div>
      {!props.overview ? (
        <Skeleton className="min-h-0 flex-1" />
      ) : groups.length === 0 ? (
        <p className="text-muted-foreground flex-1 text-sm">
          {tr(
            props.overview.total === 0
              ? "requirements.requirement.empty"
              : "requirements.requirement.emptyFilter",
          )}
        </p>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto rounded-md border">
          <table
            className="w-full table-fixed text-sm"
            // Narrower than this, the table scrolls sideways.
            style={{
              minWidth: `${18 + columns.length * (axis === "epic" ? 2 : 2.5)}rem`,
            }}
          >
            <thead className="bg-background sticky top-0 z-20 text-xs">
              <tr className="border-b">
                <th className="bg-background text-muted-foreground sticky left-0 z-10 w-72 p-2 text-start font-medium">
                  {tr("requirements.trace.col.chapter")}
                </th>
                {columns.map((it) => (
                  <th
                    key={it.number}
                    className="px-0 py-2 text-center font-medium"
                    title={it.title}
                  >
                    {it.number === 0 ? (
                      <span className="text-muted-foreground">
                        {heading(0)}
                      </span>
                    ) : (
                      <ReferenceLink kind={axis} number={it.number} />
                    )}
                    {axis === "persona" && it.title ? (
                      <div className="text-muted-foreground truncate px-0.5 font-normal">
                        {it.title}
                      </div>
                    ) : null}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {groups.map((group) => {
                const expanded = open.has(group.key);
                const cells = new Map(
                  (axis === "epic" ? group.epics : group.personas).map((it) => [
                    it.number,
                    it,
                  ]),
                );
                const read = expanded
                  ? rows.find((it) => it.key === group.key)
                  : undefined;
                const missing = read ? read.total - read.rows.length : 0;
                return (
                  <Fragment key={group.key}>
                    <tr
                      className="group/chapter hover:bg-card border-b"
                      data-testid="matrix-chapter"
                    >
                      <td className="bg-background group-hover/chapter:bg-card sticky left-0 z-10 p-0">
                        <button
                          type="button"
                          aria-expanded={expanded}
                          title={chapter(group.key)}
                          onClick={() => toggleChapter(group.key)}
                          className="flex h-9 w-full min-w-0 items-center gap-2 px-2 text-start font-medium"
                        >
                          <ChevronRight
                            className={`text-muted-foreground size-4 shrink-0 transition-transform motion-reduce:transition-none ${
                              expanded ? "rotate-90" : ""
                            }`}
                          />
                          <span className="truncate">{chapter(group.key)}</span>
                          <span className="text-muted-foreground text-xs font-normal">
                            {group.count}
                          </span>
                        </button>
                      </td>
                      {columns.map(({ number }) => {
                        const it = cells.get(number);
                        return (
                          <td key={number} className="p-0">
                            {it ? (
                              <MatrixCellButton
                                count={it.count}
                                status={it.status}
                                none={number === 0}
                                wide={axis === "persona"}
                                label={`${chapter(group.key)}, ${heading(number)}: ${it.count}`}
                                selected={
                                  cell?.key === group.key &&
                                  cell.number === number
                                }
                                onClick={() => toggleCell(group.key, number)}
                              />
                            ) : null}
                          </td>
                        );
                      })}
                    </tr>
                    {expanded && !read ? (
                      <tr className="bg-card border-b">
                        <td colSpan={span} className="h-9 ps-8 pe-2">
                          <Skeleton className="h-4 w-1/2" />
                        </td>
                      </tr>
                    ) : null}
                    {read?.rows.map((row) => (
                      <MatrixRequirementRow
                        key={row.id}
                        row={row}
                        columns={span}
                        selected={row.number === props.selected}
                        onSelect={props.onSelect}
                      />
                    ))}
                    {missing > 0 ? (
                      <tr className="bg-card border-b">
                        <td colSpan={span} className="h-9 ps-6">
                          <Button
                            variant="minimal"
                            size="sm"
                            onClick={() =>
                              setSizes((previous) => ({
                                ...previous,
                                [group.key]:
                                  (previous[group.key] ?? REQUIREMENT_PAGE) +
                                  REQUIREMENT_PAGE,
                              }))
                            }
                          >
                            {tr("requirements.trace.more", {
                              args: [String(missing)],
                            })}
                          </Button>
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

export default TraceabilityMatrix;

const LEGEND = ["verified", "failing", "in_development", "covered"] as const;

const LEGEND_LABEL_KEYS = {
  verified: "requirements.trace.cell.verified",
  failing: "requirements.trace.cell.failing",
  in_development: "requirements.trace.cell.in_development",
  covered: "requirements.trace.cell.covered",
} as const;
