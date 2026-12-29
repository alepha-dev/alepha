import { useI18n } from "alepha/react/i18n";
import { Fragment, type ReactNode, useMemo, useRef } from "react";

import { resolveDataTableEmptyState } from "./dataTableEmptyState.ts";
import { DataTableGroupMoreButton } from "./DataTableGroupMoreButton.tsx";
import { resolveMobileColumns } from "./dataTableMobile.ts";
import { DataTableMobileGroupHeader } from "./DataTableMobileGroupHeader.tsx";
import { DataTableMobileRow } from "./DataTableMobileRow.tsx";
import { DataTableMobileSkeleton } from "./DataTableMobileSkeleton.tsx";
import type {
  ColumnDef,
  DataTableCellContext,
  DataTableEmptyState,
  DataTableGroupBy,
  DataTableMobileRowContext,
  RowActionContext,
  RowActionEntry,
} from "./dataTableTypes.ts";
import { useDataTableGroups } from "./useDataTableGroups.ts";
import { useRowMotion } from "./useRowMotion.ts";

export interface DataTableMobileListProps<T> {
  data: T[];
  rowKeys: string[];
  leaving?: ReadonlySet<string>;
  flash?: Set<string>;
  firstLoad: boolean;
  visibleCols: Array<[string, ColumnDef<T>]>;
  allColumns: Record<string, ColumnDef<T>>;
  cellContext: DataTableCellContext;
  hasCheckbox: boolean;
  isRowSelectable?: (item: T) => boolean;
  selecting: boolean;
  hasRowActions: boolean;
  hasActiveFilters: boolean;
  filtersAtDefault?: boolean;
  selection: ReadonlyMap<string, T>;
  toggleRow: (item: T) => void;
  rowCtx: RowActionContext;
  rowActions?: (item: T) => RowActionEntry<T>[];
  rowActionsDisplay?: "menu" | "inline";
  striped?: boolean;
  onRowClick?: (item: T) => void;
  isRowActive?: (item: T) => boolean;
  empty?: ReactNode;
  emptyMessage?: string;
  emptyState?: DataTableEmptyState;
  noMatchState?: DataTableEmptyState;
  groupBy?: DataTableGroupBy<T>;
  groupCounts?: Record<string, number>;
  renderMobileRow?: (item: T, context: DataTableMobileRowContext) => ReactNode;
}

/**
 * The mobile Semantic Feed List body of `DataTable`: renders feed skeletons on
 * first load, centered empty/no-match states, collapsible groups, or stacked
 * feed items with FLIP optimistic row motion.
 */
export const DataTableMobileList = <T,>(props: DataTableMobileListProps<T>) => {
  const {
    data,
    rowKeys,
    firstLoad,
    visibleCols,
    hasCheckbox,
    selecting,
    hasRowActions,
    hasActiveFilters,
    selection,
    toggleRow,
    rowCtx,
  } = props;
  const { tr } = useI18n();
  const listRef = useRef<HTMLDivElement>(null);
  const leaving = props.leaving ?? NO_KEYS;
  const groups = useDataTableGroups({
    data,
    groupBy: props.groupBy,
    groupCounts: props.groupCounts,
  });

  useRowMotion({
    body: listRef,
    rowKeys,
    leaving,
    flash: props.flash ?? NO_FLASH,
  });

  const buckets = useMemo(
    () => resolveMobileColumns(visibleCols),
    [visibleCols],
  );

  const emptyResolved = resolveDataTableEmptyState({
    hasActiveFilters,
    filtersAtDefault: props.filtersAtDefault,
    emptyMessage: props.emptyMessage,
    emptyState: props.emptyState,
    noMatchState: props.noMatchState,
    tr,
  });

  if (firstLoad && data.length === 0) {
    return <DataTableMobileSkeleton />;
  }

  if (data.length === 0 && !groups?.length) {
    const EmptyIcon = emptyResolved.Icon;
    return (
      <div
        data-slot="data-table-mobile-list"
        className="flex flex-1 flex-col items-center justify-center"
      >
        {props.empty ?? (
          <div className="flex flex-col items-center justify-center gap-2 px-6 py-12 text-center">
            <EmptyIcon className="text-muted-foreground size-8 opacity-40" />
            <p className="text-foreground text-sm font-medium">
              {emptyResolved.title}
            </p>
            {emptyResolved.description ? (
              <p className="text-muted-foreground max-w-xs text-sm text-balance">
                {emptyResolved.description}
              </p>
            ) : null}
            {emptyResolved.action ? (
              <div className="pt-2">{emptyResolved.action}</div>
            ) : null}
          </div>
        )}
      </div>
    );
  }

  const renderItem = (item: T, rowIndex: number) => {
    const key = rowKeys[rowIndex];
    return (
      <DataTableMobileRow<T>
        key={key}
        item={item}
        rowKey={key}
        buckets={buckets}
        allColumns={props.allColumns}
        cellContext={props.cellContext}
        hasCheckbox={hasCheckbox}
        selecting={selecting}
        isSelected={selection.has(key)}
        isSelectable={props.isRowSelectable?.(item) ?? true}
        isLeaving={leaving.has(key)}
        isActive={props.isRowActive?.(item) ?? false}
        striped={props.striped}
        toggleRow={toggleRow}
        onRowClick={props.onRowClick}
        hasRowActions={hasRowActions}
        rowActions={props.rowActions}
        rowActionsDisplay={props.rowActionsDisplay}
        rowCtx={rowCtx}
        renderMobileRow={props.renderMobileRow}
      />
    );
  };

  return (
    <div
      ref={listRef}
      role="list"
      data-slot="data-table-mobile-list"
      className="divide-border divide-y"
    >
      {groups
        ? groups.map((group) => (
            <Fragment key={`group:${group.key}`}>
              <DataTableMobileGroupHeader
                groupKey={group.key}
                label={
                  props.groupBy?.label
                    ? props.groupBy.label(
                        group.key,
                        group.indexes.map((index) => data[index]),
                      )
                    : group.key
                }
                count={group.count}
                collapsed={group.collapsed}
                onToggle={group.toggle}
              />
              {group.collapsed
                ? null
                : group.indexes.map((index) => renderItem(data[index], index))}
              {group.collapsed || group.missing === 0 ? null : group.indexes
                  .length === 0 ? (
                <DataTableMobileSkeleton />
              ) : props.groupBy?.onLoadMore ? (
                <div className="p-2">
                  <DataTableGroupMoreButton
                    groupKey={group.key}
                    missing={group.missing}
                    onLoadMore={props.groupBy.onLoadMore}
                  />
                </div>
              ) : null}
            </Fragment>
          ))
        : data.map((item, rowIndex) => renderItem(item, rowIndex))}
    </div>
  );
};

const NO_KEYS: ReadonlySet<string> = new Set();
const NO_FLASH = new Set<string>();
