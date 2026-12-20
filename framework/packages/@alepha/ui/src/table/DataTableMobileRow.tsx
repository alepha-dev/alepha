import { useI18n } from "alepha/react/i18n";
import type { ReactNode } from "react";

import { Checkbox } from "../core/Checkbox.tsx";
import { cn } from "../core/utils.ts";
import {
  isEmptyCellNode,
  type MobileColumnBuckets,
} from "./dataTableMobile.ts";
import {
  DataTableRowActionPrimary,
  splitPrimaryRowActions,
} from "./DataTableRowActionPrimary.tsx";
import { DataTableRowActionsInline } from "./DataTableRowActionsInline.tsx";
import { DataTableRowActionsMenu } from "./DataTableRowActionsMenu.tsx";
import type {
  ColumnDef,
  DataTableCellContext,
  DataTableMobileRowContext,
  RowActionContext,
  RowActionEntry,
} from "./dataTableTypes.ts";

export interface DataTableMobileRowProps<T> {
  item: T;
  rowKey: string;
  buckets: MobileColumnBuckets<T>;
  allColumns: Record<string, ColumnDef<T>>;
  cellContext: DataTableCellContext;
  hasCheckbox: boolean;
  selecting: boolean;
  isSelected: boolean;
  isSelectable?: boolean;
  isLeaving: boolean;
  isActive: boolean;
  striped?: boolean;
  toggleRow: (item: T) => void;
  onRowClick?: (item: T) => void;
  hasRowActions: boolean;
  rowActions?: (item: T) => RowActionEntry<T>[];
  rowActionsDisplay?: "menu" | "inline";
  rowCtx: RowActionContext;
  renderMobileRow?: (item: T, context: DataTableMobileRowContext) => ReactNode;
}

/**
 * One item of the mobile Semantic Feed List.
 *
 * Lays out the row's columns by semantic slot (`title`, `body`, `badge`,
 * `meta`, `detail`) with an always-reachable top-right action menu, optional
 * leading checkbox while selection mode is active, and zero horizontal scroll.
 */
export const DataTableMobileRow = <T,>(props: DataTableMobileRowProps<T>) => {
  const {
    item,
    rowKey,
    buckets,
    cellContext,
    hasCheckbox,
    selecting,
    isSelected,
    isLeaving,
    isActive,
    hasRowActions,
    rowActions,
    rowActionsDisplay,
    rowCtx,
  } = props;
  const { tr } = useI18n();

  const renderActions = (): ReactNode => {
    if (!hasRowActions || !rowActions) return null;
    if (rowActionsDisplay === "inline") {
      return (
        <DataTableRowActionsInline
          actions={rowActions(item)}
          item={item}
          ctx={rowCtx}
        />
      );
    }
    const { primary, rest } = splitPrimaryRowActions(rowActions(item));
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

  const actionsNode = renderActions();

  const isSelectable = props.isSelectable ?? true;

  const handleClick = () => {
    if (selecting && hasCheckbox) {
      if (isSelectable) props.toggleRow(item);
      return;
    }
    props.onRowClick?.(item);
  };

  const clickable =
    selecting && hasCheckbox ? isSelectable : Boolean(props.onRowClick);

  if (props.renderMobileRow) {
    const mobileCtx: DataTableMobileRowContext = {
      selected: isSelected,
      toggleSelect: () => {
        if (isSelectable) props.toggleRow(item);
      },
      selecting,
      cellContext,
      actions: actionsNode,
      renderCell: (key) => {
        const def = props.allColumns[key];
        return def ? def.cell(item, cellContext) : null;
      },
    };
    return (
      // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions -- pointer shortcut matching TableRow; controls and links inside own keyboard focus
      <div
        role="listitem"
        data-row-key={rowKey}
        data-leaving={isLeaving || undefined}
        aria-hidden={isLeaving || undefined}
        aria-current={isActive || undefined}
        data-active={isActive || undefined}
        inert={isLeaving || undefined}
        onClick={handleClick}
        className={cn(
          "px-3 py-3 transition-colors",
          clickable && "hover:bg-hover-weak cursor-pointer",
          props.striped && "even:bg-muted/40",
          isSelected && "bg-hover-weak",
          isActive && "bg-hover hover:bg-hover",
        )}
      >
        {props.renderMobileRow(item, mobileCtx)}
      </div>
    );
  }

  const titleCells = buckets.title
    .map(([key, def]) => ({ key, node: def.cell(item, cellContext) }))
    .filter(({ node }) => !isEmptyCellNode(node));

  const bodyCells = buckets.body
    .map(([key, def]) => ({ key, node: def.cell(item, cellContext) }))
    .filter(({ node }) => !isEmptyCellNode(node));

  const badgeCells = buckets.badge
    .map(([key, def]) => ({ key, node: def.cell(item, cellContext) }))
    .filter(({ node }) => !isEmptyCellNode(node));

  const metaCells = buckets.meta
    .map(([key, def]) => ({ key, node: def.cell(item, cellContext) }))
    .filter(({ node }) => !isEmptyCellNode(node));

  const detailCells = buckets.detail
    .map(([key, def]) => ({
      key,
      label: def.label,
      node: def.cell(item, cellContext),
    }))
    .filter(({ node }) => !isEmptyCellNode(node));

  const hasFooterRow = badgeCells.length > 0 || metaCells.length > 0;

  return (
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions -- pointer shortcut matching TableRow; controls and links inside own keyboard focus
    <div
      role="listitem"
      data-slot="data-table-mobile-row"
      data-row-key={rowKey}
      data-leaving={isLeaving || undefined}
      aria-hidden={isLeaving || undefined}
      aria-current={isActive || undefined}
      data-active={isActive || undefined}
      inert={isLeaving || undefined}
      onClick={handleClick}
      className={cn(
        "flex items-start gap-2.5 px-3 py-3 transition-colors",
        clickable && "hover:bg-hover-weak cursor-pointer",
        props.striped && "even:bg-muted/40",
        isSelected && "bg-hover-weak",
        isActive && "bg-hover hover:bg-hover",
      )}
    >
      {hasCheckbox && selecting && (
        // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- bubbling guard around the Checkbox control inside
        <div className="shrink-0 pt-0.5" onClick={(e) => e.stopPropagation()}>
          <Checkbox
            checked={isSelected}
            disabled={!isSelectable}
            onCheckedChange={() => props.toggleRow(item)}
            aria-label={tr("dataTable.selectRow", {
              default: "Select row",
            })}
          />
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col gap-2">
        {/* Top row: primary title wrapping cleanly + top-right actions */}
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1 space-y-0.5 text-sm [&_.whitespace-nowrap]:whitespace-normal [&_a]:line-clamp-2 [&_a]:whitespace-normal">
            {titleCells.map(({ key, node }) => (
              <div key={key} className="min-w-0">
                {node}
              </div>
            ))}
          </div>
          {actionsNode && (
            // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- bubbling guard around the row action buttons inside
            <div
              className="-me-1.5 -mt-1 shrink-0"
              onClick={(e) => e.stopPropagation()}
            >
              {actionsNode}
            </div>
          )}
        </div>

        {/* Full-width body blocks (e.g. progress bars, previews) */}
        {bodyCells.length > 0 && (
          <div className="flex min-w-0 flex-col gap-1.5">
            {bodyCells.map(({ key, node }) => (
              <div key={key} className="w-full min-w-0">
                {node}
              </div>
            ))}
          </div>
        )}

        {/* Inline badges + metadata footer row */}
        {hasFooterRow && (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
            {badgeCells.map(({ key, node }) => (
              <div key={key} className="inline-flex min-w-0 items-center">
                {node}
              </div>
            ))}
            {metaCells.length > 0 && (
              <div
                className={cn(
                  "text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-1 text-xs",
                  badgeCells.length > 0 && "ms-auto",
                )}
              >
                {metaCells.map(({ key, node }) => (
                  <div key={key} className="inline-flex min-w-0 items-center">
                    {node}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Labeled key-value grid for secondary detail columns */}
        {detailCells.length > 0 && (
          <dl className="border-border/60 grid grid-cols-2 gap-x-3 gap-y-1.5 border-t pt-2 text-xs">
            {detailCells.map(({ key, label, node }) => (
              <div key={key} className="flex min-w-0 flex-col gap-0.5">
                <dt className="text-muted-foreground truncate text-[11px]">
                  {label}
                </dt>
                <dd className="min-w-0 break-words">{node}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    </div>
  );
};
