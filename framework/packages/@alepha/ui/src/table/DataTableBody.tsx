import { useI18n } from "alepha/react/i18n";
import { Inbox, SearchX } from "lucide-react";
import { type CSSProperties, type ReactNode, useRef, useState } from "react";

import { Checkbox } from "../core/Checkbox.tsx";
import { TableBody, TableCell, TableRow } from "../core/Table.tsx";
import { cn } from "../core/utils.ts";
import { DataTableGroupRow } from "./DataTableGroupRow.tsx";
import { splitPrimaryRowActions } from "./DataTableRowActionPrimary.tsx";
import { DataTableRowActionPrimary } from "./DataTableRowActionPrimary.tsx";
import { DataTableRowActionsInline } from "./DataTableRowActionsInline.tsx";
import { DataTableRowActionsMenu } from "./DataTableRowActionsMenu.tsx";
import { DataTableSkeletonRows } from "./DataTableSkeletonRows.tsx";
import type {
  DataTableCellContext,
  DataTableEmptyState,
  DataTableGroupBy,
  ColumnDef,
  RowActionContext,
  RowActionEntry,
} from "./dataTableTypes.ts";
import { useRowMotion } from "./useRowMotion.ts";

export interface DataTableBodyProps<T> {
  /**
   * The table's `cellPadding` classes for a body cell, merged before a
   * column's own `className`.
   */
  cellClassName?: string;
  /**
   * Minimum height applied to data rows and loading skeleton rows (defaults
   * to `42` px). Applied as `height` on `<tr>`, which acts as a minimum
   * height in CSS table layout while taller rows still expand naturally.
   */
  rowMinHeight?: number | string;
  data: T[];
  /**
   * One key per row of `data`, index for index.
   */
  rowKeys: string[];
  /**
   * Rows an optimistic remove is taking off: drawn, inert, playing their
   * exit.
   */
  leaving?: ReadonlySet<string>;
  /**
   * Rows an optimistic patch just redrew, flashed once.
   */
  flash?: Set<string>;
  /**
   * No answer yet: skeleton rows rather than the empty state. Never true
   * through a reload, so an empty list reloading keeps its empty state.
   */
  firstLoad: boolean;
  /**
   * The visible columns, in the reader's order.
   */
  visibleCols: Array<[string, ColumnDef<T>]>;
  /**
   * Handed to every cell beside its row.
   */
  cellContext: DataTableCellContext;
  hasCheckbox: boolean;
  hasRowActions: boolean;
  /**
   * Whether a filter is set, which picks the no-match empty state over the
   * no-items one.
   */
  hasActiveFilters: boolean;
  /**
   * Whether the filters are the table's declared `initialValues`: an empty
   * page there keeps `emptyMessage`.
   */
  filtersAtDefault?: boolean;
  selection: ReadonlyMap<string, T>;
  toggleRow: (item: T) => void;
  rowCtx: RowActionContext;
  rowActions?: (item: T) => RowActionEntry<T>[];
  /**
   * The table's `rowActionsDisplay`.
   */
  rowActionsDisplay?: "menu" | "inline";
  /**
   * The table's `striped`.
   */
  striped?: boolean;
  onRowClick?: (item: T) => void;
  /**
   * The key of the row the keyboard focus is on (the table's `keyboard`),
   * drawn marked.
   */
  focusedKey?: string;
  /**
   * Called with a row's key when it is clicked, so a click moves the
   * keyboard focus there. Absent while `keyboard` is off.
   */
  onRowFocus?: (key: string) => void;
  /**
   * The table's `isRowActive`.
   */
  isRowActive?: (item: T) => boolean;
  onRowHover?: (item: T | undefined) => void;
  empty?: ReactNode;
  emptyMessage?: string;
  emptyState?: DataTableEmptyState;
  noMatchState?: DataTableEmptyState;
  /**
   * The table's `groupBy`: rows drawn under folding group headers.
   */
  groupBy?: DataTableGroupBy<T>;
  /**
   * Each group's row count over every page (static rows): what a group's
   * header shows when the table is paged. Absent, it counts the rows here.
   */
  groupCounts?: Record<string, number>;
}

/**
 * The table body: skeleton rows while the first page loads, the empty state
 * when the page came back empty, the rows otherwise.
 */
export const DataTableBody = <T,>(props: DataTableBodyProps<T>) => {
  const {
    data,
    rowKeys,
    firstLoad,
    visibleCols,
    hasCheckbox,
    hasRowActions,
    hasActiveFilters,
    selection,
    toggleRow,
    rowCtx,
  } = props;
  const { tr } = useI18n();
  const bodyRef = useRef<HTMLTableSectionElement>(null);
  const leaving = props.leaving ?? NO_KEYS;
  const rowStyle = resolveRowStyle(props.rowMinHeight);
  // The groups the reader flipped from the default (open, or folded under
  // `defaultCollapsed`). Not stored: a reload shows the default again.
  const [flipped, setFlipped] = useState<ReadonlySet<string>>(NO_KEYS);
  const colSpan =
    visibleCols.length + (hasCheckbox ? 1 : 0) + (hasRowActions ? 1 : 0);
  useRowMotion({
    body: bodyRef,
    rowKeys,
    leaving,
    flash: props.flash ?? NO_FLASH,
  });

  // Which empty state applies, resolved here rather than in the JSX because
  // the answer is one boolean and the branch is four values deep.
  //
  // `hasActiveFilters` is already false whenever `props.filters` is unset, so
  // a table with no filter form can only ever reach the "no items" side.
  const emptyOverride =
    (hasActiveFilters ? props.noMatchState : props.emptyState) ?? {};
  const EmptyIcon = emptyOverride.icon ?? (hasActiveFilters ? SearchX : Inbox);
  // `emptyMessage` is the no-items title only (#Q3820): "No epics yet." is
  // false of a list whose filter hid every row, so a filtered empty page
  // falls through to the no-match defaults.
  // A default view (`initialValues`) is the list as it is meant to be read,
  // not a reader's filter, so it keeps the message.
  const emptyMessage =
    hasActiveFilters && !props.filtersAtDefault
      ? undefined
      : props.emptyMessage;
  const emptyTitle =
    emptyOverride.title ??
    emptyMessage ??
    String(
      hasActiveFilters
        ? tr("dataTable.noMatchTitle", { default: "No match" })
        : tr("dataTable.emptyTitle", { default: "No items" }),
    );
  const emptyAction = emptyOverride.action;
  // Suppressed by a bare `emptyMessage`: that prop is the whole message, and
  // pairing someone's "No artifacts yet" with a stock second line reads as a
  // component talking over its caller.
  const emptyDescription =
    emptyOverride.description ??
    (emptyMessage
      ? undefined
      : String(
          hasActiveFilters
            ? tr("dataTable.noMatchDescription", {
                default: "Try adjusting or clearing the filters.",
              })
            : tr("dataTable.emptyDescription", {
                default: "Nothing here yet.",
              }),
        ));

  // The three-dots menu, after the `primary` actions drawn as labelled
  // buttons, which leave the menu.
  const renderMenuActions = (item: T) => {
    const { primary, rest } = splitPrimaryRowActions(props.rowActions!(item));
    if (primary.length === 0) {
      return (
        <DataTableRowActionsMenu actions={rest} item={item} ctx={rowCtx} />
      );
    }
    return (
      <div className="flex items-center justify-end gap-1">
        {primary.map((action) => (
          <DataTableRowActionPrimary
            key={action.label}
            action={action}
            item={item}
            ctx={rowCtx}
          />
        ))}
        <DataTableRowActionsMenu actions={rest} item={item} ctx={rowCtx} />
      </div>
    );
  };

  const renderRow = (item: T, rowIndex: number) => {
    const key = rowKeys[rowIndex];
    const isSelected = selection.has(key);
    const isLeaving = leaving.has(key);
    const isActive = props.isRowActive?.(item) ?? false;
    const isFocused = props.focusedKey === key;
    return (
      <TableRow
        key={key}
        style={rowStyle}
        data-row-key={key}
        data-leaving={isLeaving || undefined}
        aria-hidden={isLeaving || undefined}
        aria-current={isActive || undefined}
        data-active={isActive || undefined}
        data-focused={isFocused || undefined}
        inert={isLeaving || undefined}
        onClick={() => {
          props.onRowFocus?.(key);
          props.onRowClick?.(item);
        }}
        // Per row, both halves. Moving from one row to the next fires
        // the old row's `mouseleave` BEFORE the new row's `mouseenter`,
        // so the clear can never wipe the value the enter just set.
        onMouseEnter={() => props.onRowHover?.(item)}
        onMouseLeave={() => props.onRowHover?.(undefined)}
        className={cn(
          // Stays: the global cursor rule in `styles.css` covers
          // controls and menu items, and a `<tr>` is neither. It
          // is also conditional, which no blanket rule could be -
          // a row is only clickable when a handler was given.
          props.onRowClick && "cursor-pointer",
          props.striped && "even:bg-muted/40",
          isSelected && "bg-hover-weak",
          isActive && "bg-hover hover:bg-hover",
          // The keyboard focus: a tint and a bar on the start edge. The bar
          // is on the first cell, since WebKit paints no `box-shadow` on a
          // table row.
          isFocused &&
            "bg-hover-weak [&>td:first-child]:shadow-[inset_2px_0_0_0_var(--primary)]",
        )}
      >
        {hasCheckbox && (
          <TableCell
            className={props.cellClassName}
            onClick={(e) => e.stopPropagation()}
          >
            <Checkbox
              checked={isSelected}
              onCheckedChange={() => toggleRow(item)}
              aria-label={tr("dataTable.selectRow", {
                default: "Select row",
              })}
            />
          </TableCell>
        )}
        {visibleCols.map(([key, def]) => (
          <TableCell
            key={key}
            className={cn(
              props.cellClassName,
              def.className,
              def.align === "right" && "text-end",
              def.align === "center" && "text-center",
            )}
          >
            {def.cell(item, props.cellContext)}
          </TableCell>
        ))}
        {hasRowActions && (
          <TableCell
            className={cn(props.cellClassName, "text-end")}
            onClick={(e) => e.stopPropagation()}
          >
            {props.rowActionsDisplay === "inline" ? (
              <DataTableRowActionsInline
                actions={props.rowActions!(item)}
                item={item}
                ctx={rowCtx}
              />
            ) : (
              renderMenuActions(item)
            )}
          </TableCell>
        )}
      </TableRow>
    );
  };

  // Groups in row order (or `groupBy.order`), each with its rows' indexes
  // into `data`, so a row keeps its key, selection and motion.
  const groups = props.groupBy ? groupRows(data, props.groupBy) : undefined;

  return (
    <TableBody ref={bodyRef}>
      {firstLoad && data.length === 0 ? (
        <DataTableSkeletonRows
          cellClassName={props.cellClassName}
          rowStyle={rowStyle}
          rows={3}
          cols={
            visibleCols.length + (hasCheckbox ? 1 : 0) + (hasRowActions ? 1 : 0)
          }
        />
      ) : data.length === 0 ? (
        <TableRow className="hover:bg-transparent">
          <TableCell
            colSpan={
              visibleCols.length +
              (hasCheckbox ? 1 : 0) +
              (hasRowActions ? 1 : 0)
            }
            // `h-full` and the cell's inherited `align-middle` are
            // what centre the state vertically. The chain is three
            // links long and every one is load-bearing: the scroller
            // above grows to the container, the `<table>` takes its
            // height, and this - the only body row - takes what the
            // header leaves. Break any of them and the state sits
            // tucked under the header instead of in the middle.
            //
            // `whitespace-normal` undoes the `whitespace-nowrap` every
            // cell carries, which is right for a data cell and wrong
            // for a sentence: the description would run off the side
            // and widen the table's own horizontal scroller.
            className="h-full p-0 whitespace-normal"
          >
            {props.empty ?? (
              <div className="flex flex-col items-center justify-center gap-2 px-6 py-12 text-center">
                <EmptyIcon className="text-muted-foreground size-8 opacity-40" />
                <p className="text-foreground text-sm font-medium">
                  {emptyTitle}
                </p>
                {emptyDescription ? (
                  <p className="text-muted-foreground max-w-xs text-sm text-balance">
                    {emptyDescription}
                  </p>
                ) : null}
                {/* `pt-2` on top of the block's `gap-2`: the action is
                    a separate beat from the sentence explaining it,
                    and at one gap it reads as a third line of text. */}
                {emptyAction ? <div className="pt-2">{emptyAction}</div> : null}
              </div>
            )}
          </TableCell>
        </TableRow>
      ) : groups ? (
        groups.map((group) => {
          const collapsed =
            (props.groupBy?.defaultCollapsed ?? false) !==
            flipped.has(group.key);
          return [
            <DataTableGroupRow
              key={`group:${group.key}`}
              groupKey={group.key}
              label={
                props.groupBy?.label
                  ? props.groupBy.label(
                      group.key,
                      group.indexes.map((index) => data[index]),
                    )
                  : group.key
              }
              count={props.groupCounts?.[group.key] ?? group.indexes.length}
              collapsed={collapsed}
              colSpan={colSpan}
              cellClassName={props.cellClassName}
              onToggle={() =>
                setFlipped((previous) => {
                  const next = new Set(previous);
                  if (next.has(group.key)) next.delete(group.key);
                  else next.add(group.key);
                  return next;
                })
              }
            />,
            ...(collapsed
              ? []
              : group.indexes.map((index) => renderRow(data[index], index))),
          ];
        })
      ) : (
        data.map((item, rowIndex) => renderRow(item, rowIndex))
      )}
    </TableBody>
  );
};

const NO_KEYS: ReadonlySet<string> = new Set();
const NO_FLASH = new Set<string>();
const DEFAULT_ROW_MIN_HEIGHT = 42;

/**
 * Turns `rowMinHeight` into an inline `height` style for `<tr>`. Standard CSS
 * ignores `min-height` on table rows, whereas `height` on `<tr>` acts as a
 * minimum height floor in CSS table layout while taller content still grows.
 */
const resolveRowStyle = (
  rowMinHeight: number | string | undefined,
): CSSProperties | undefined => {
  const resolved =
    rowMinHeight === undefined ? DEFAULT_ROW_MIN_HEIGHT : rowMinHeight;
  if (typeof resolved === "number") {
    return resolved > 0 ? { height: `${resolved}px` } : undefined;
  }
  const trimmed = resolved.trim();
  return trimmed !== "" ? { height: trimmed } : undefined;
};

/**
 * Splits the rows into the groups of a `groupBy`: in row order unless
 * `order` sorts the keys, each group holding its rows' indexes.
 */
const groupRows = <T,>(
  data: T[],
  groupBy: DataTableGroupBy<T>,
): Array<{ key: string; indexes: number[] }> => {
  const groups = new Map<string, number[]>();
  data.forEach((item, index) => {
    const key = groupBy.key(item);
    const indexes = groups.get(key);
    if (indexes) indexes.push(index);
    else groups.set(key, [index]);
  });
  const keys = [...groups.keys()];
  if (groupBy.order) keys.sort(groupBy.order);
  return keys.map((key) => ({ key, indexes: groups.get(key)! }));
};
