import { useI18n } from "alepha/react/i18n";
import { X } from "lucide-react";
import { useState } from "react";

import { Button } from "../core/Button.tsx";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "../core/Tooltip.tsx";
import { cn } from "../core/utils.ts";
import { DataTableBulkMenu } from "./DataTableBulkMenu.tsx";
import type {
  BulkAction,
  BulkActionContext,
  BulkMenuAction,
} from "./dataTableTypes.ts";

export interface DataTableBulkBarProps<T> {
  /**
   * The selection across every page, as `useTableSelection` holds it. Only
   * its size is read here.
   */
  selection: ReadonlyMap<string, T>;
  selectedItems: T[];
  /**
   * The bulk actions offered for this selection, already narrowed by their
   * `visible` predicate.
   */
  visibleBulkActions: Array<BulkAction<T> | BulkMenuAction<T>>;
  bulkCtx: BulkActionContext;
  clearSelection: () => void;
}

/**
 * The floating pill of bulk actions, shown while rows are selected.
 *
 * An action whose `onClick` returns a promise holds the pill until it
 * settles: every button is disabled and the running one spins, so a bulk
 * write cannot be sent twice by a second click while the first is on the
 * wire.
 */
export const DataTableBulkBar = <T,>(props: DataTableBulkBarProps<T>) => {
  const {
    selection,
    selectedItems,
    visibleBulkActions,
    bulkCtx,
    clearSelection,
  } = props;
  const { tr } = useI18n();
  // The label of the action whose promise is pending, if any.
  const [running, setRunning] = useState<string>();

  const run = async (action: BulkAction<T>) => {
    const result = action.onClick(selectedItems, bulkCtx);
    if (!(result instanceof Promise)) return;
    setRunning(action.label);
    try {
      await result;
    } finally {
      setRunning(undefined);
    }
  };

  const clearLabel = tr("dataTable.clearSelection", {
    default: "Clear selection",
  });

  return (
    // Linear-style floating action pill: fixed at the bottom-center of
    // the viewport, dark surface that stays readable in both themes
    // because the colors are hard-coded (theme-relative `bg-foreground`
    // inverts awkwardly against a white container in dark mode).
    <TooltipProvider>
      <div className="pointer-events-none fixed inset-x-0 bottom-6 z-40 flex justify-center px-3">
        <div className="animate-in fade-in-0 slide-in-from-bottom-2 pointer-events-auto flex max-w-full items-center gap-1 overflow-x-auto rounded-full bg-zinc-900 px-3 py-1.5 text-zinc-100 shadow-lg ring-1 ring-white/10 duration-150">
          <span className="ps-2 pe-1 text-sm tabular-nums">
            {tr("dataTable.selected", {
              count: selection.size,
              default: "{count} selected",
            })}
          </span>
          <span className="mx-1 h-4 w-px bg-white/20" />
          {visibleBulkActions.map((action) => {
            if ("items" in action) {
              return (
                <DataTableBulkMenu<T>
                  key={action.label}
                  action={action}
                  selected={selectedItems}
                  ctx={bulkCtx}
                />
              );
            }
            const ActionIcon = action.icon;
            const count = action.count?.(selectedItems);
            const accessibleLabel =
              count !== undefined ? `${action.label} ${count}` : action.label;
            // Never the default solid primary: its darker-than-fill border,
            // gradient and top highlight survive a `bg-*` override and draw a
            // blue ring on this dark pill. `minimal` carries none of them, so a
            // destructive action paints its red fill onto that instead.
            //
            // An icon alone says nothing, so its tooltip must open even while
            // a bulk action runs and the pill is disabled. A native
            // `disabled` button gets no pointer events and never opens one:
            // `focusableWhenDisabled` renders `aria-disabled` instead (Base UI
            // still swallows the click), and the classes put back the pointer
            // and the disabled look the Button's
            // `aria-disabled:pointer-events-none` and `disabled:` styles would
            // otherwise take away, keep the running action's progress cursor,
            // and stop the press-down nudge, which would promise a click. The
            // nudge's `!`: the Button's `not-disabled:active:...` rule
            // outranks a plain `aria-disabled:active:` one, and without the
            // native attribute `:not(:disabled)` matches.
            if (ActionIcon) {
              return (
                <Tooltip key={action.label}>
                  <TooltipTrigger
                    render={
                      <Button
                        type="button"
                        size="icon"
                        variant="minimal"
                        intent={action.destructive ? "danger" : "none"}
                        className={cn(
                          "rounded-full aria-disabled:pointer-events-auto aria-disabled:opacity-50 aria-disabled:not-aria-busy:cursor-not-allowed aria-disabled:active:translate-y-0!",
                          action.destructive
                            ? "bg-red-600 text-white hover:bg-red-500 hover:text-white"
                            : "text-zinc-100 hover:bg-white/10 hover:text-zinc-100",
                        )}
                        aria-label={accessibleLabel}
                        focusableWhenDisabled
                        disabled={running !== undefined}
                        loading={running === action.label}
                        onClick={() => void run(action)}
                      />
                    }
                  >
                    <ActionIcon className="size-4" />
                  </TooltipTrigger>
                  <TooltipContent side="top">
                    {action.label}
                    {count !== undefined && (
                      <>
                        {" "}
                        <span className="tabular-nums opacity-70">{count}</span>
                      </>
                    )}
                  </TooltipContent>
                </Tooltip>
              );
            }
            return (
              <Button
                key={action.label}
                type="button"
                size="sm"
                variant="minimal"
                intent={action.destructive ? "danger" : "none"}
                className={
                  action.destructive
                    ? "h-8 rounded-full bg-red-600 text-white hover:bg-red-500 hover:text-white"
                    : "h-8 rounded-full text-zinc-100 hover:bg-white/10 hover:text-zinc-100"
                }
                disabled={running !== undefined}
                loading={running === action.label}
                onClick={() => void run(action)}
              >
                {action.label}
                {count !== undefined && (
                  // The space keeps the accessible name "Shelve 3", not
                  // "Shelve3"; the flex gap does the visual spacing.
                  <>
                    {" "}
                    <span className="tabular-nums opacity-70">{count}</span>
                  </>
                )}
              </Button>
            );
          })}
          <span className="mx-1 h-4 w-px bg-white/20" />
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  size="icon"
                  variant="minimal"
                  className="size-8 rounded-full text-zinc-400 hover:bg-white/10 hover:text-zinc-100"
                  onClick={clearSelection}
                  aria-label={clearLabel}
                />
              }
            >
              <X className="size-4" />
            </TooltipTrigger>
            <TooltipContent side="top">{clearLabel}</TooltipContent>
          </Tooltip>
        </div>
      </div>
    </TooltipProvider>
  );
};
