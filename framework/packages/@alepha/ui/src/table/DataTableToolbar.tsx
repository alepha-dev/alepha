import type { ZObject } from "alepha";
import type { FormModel } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { ListChecks, RefreshCw } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "../core/Button.tsx";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "../core/Tooltip.tsx";
import { useHasDialogProvider } from "../core/useDialog.tsx";
import { cn } from "../core/utils.ts";
import { DataTableColumnPicker } from "./DataTableColumnPicker.tsx";
import { DataTableFilterBar } from "./DataTableFilterBar.tsx";
import { DataTableFilterDialog } from "./DataTableFilterDialog.tsx";
import {
  dataTableFilterBarFields,
  isDataTableFilterAddable,
} from "./dataTableFilterFields.ts";
import { DataTableFilterMenu } from "./DataTableFilterMenu.tsx";
import { DataTableHelpButton } from "./DataTableHelpButton.tsx";
import type { DataTablePersistenceStorage } from "./dataTablePersistence.ts";
import type {
  DataTableFilterFields,
  DataTableFilters,
  ColumnDef,
  TableAction,
} from "./dataTableTypes.ts";
import type { DataTableFilterDefinition } from "./useDataTableFilterForm.ts";

export interface DataTableToolbarProps<T> {
  columns: Record<string, ColumnDef<T>>;
  filters?: DataTableFilters<DataTableFilterFields>;
  /**
   * The table's own filter form.
   */
  form?: FormModel<ZObject>;
  /**
   * What the filters are, as read at mount. The bar is drawn from it and from
   * `filters.fields`, read every render.
   */
  filterDefinition?: DataTableFilterDefinition;
  /**
   * Whether Clear filters would change anything.
   */
  canResetFilters: boolean;
  /**
   * The table's `headerPopup`: column filters stay off the bar.
   */
  headerPopup?: boolean;
  /**
   * The table's `leading` slot, drawn first on the row.
   */
  leading?: ReactNode;
  /**
   * The table's `afterFilters` slot, drawn against the last filter.
   */
  afterFilters?: ReactNode;
  toolbar?: ReactNode;
  /**
   * The table's sort menu button, drawn before `toolbar`.
   */
  sortControl?: ReactNode;
  /**
   * Auto-synthesized mobile sort control when `mobileFeed` is active and no
   * explicit `sortMenu` was given.
   */
  mobileSortControl?: ReactNode;
  actions?: TableAction[];
  /**
   * The table's `help`, behind the `?` that closes the icon group. The
   * table passes `undefined` for a node that draws nothing.
   */
  help?: ReactNode;
  isMobile: boolean;
  /**
   * Whether the table is rendering in mobile Semantic Feed List mode.
   */
  mobileFeed?: boolean;
  /**
   * Whether bulk selection is enabled on this table.
   */
  hasCheckbox?: boolean;
  /**
   * Whether mobile selection mode is currently active.
   */
  selectMode?: boolean;
  /**
   * Toggles mobile selection mode.
   */
  onSelectModeChange?: (active: boolean) => void;
  showColumnPicker: boolean;
  showActionsMenu: boolean;
  activeFilterCount: number;
  /**
   * Whether the table reads its filters back from the query, which is what
   * makes a shared link worth copying.
   */
  canShare: boolean;
  resetFilters: () => void;
  shareFilters: () => Promise<void>;
  /**
   * The table's `persistenceKey` and `persistenceStorage`, for the filters
   * saved under a name.
   */
  persistenceKey?: string;
  persistenceStorage?: DataTablePersistenceStorage;
  /**
   * Every column key, in the reader's order.
   */
  orderedKeys: string[];
  visibleColumns: Set<string>;
  toggleColumn: (id: string) => void;
  reorderColumn: (key: string, target: string) => void;
  isRefreshing: boolean;
  handleRefreshClick: () => void;
  /**
   * The table's `chromeClassName`, merged after the bar's own classes.
   */
  className?: string;
}

/**
 * The bar above the rows: the caller's `leading` slot, the filter form (or its
 * dialog on a phone), the caller's `afterFilters` and `toolbar` slots and
 * `actions`, then the column picker, the filter menu, refresh and help.
 */
export const DataTableToolbar = <T,>(props: DataTableToolbarProps<T>) => {
  const {
    form,
    isMobile,
    showColumnPicker,
    showActionsMenu,
    activeFilterCount,
    canShare,
    resetFilters,
    shareFilters,
    orderedKeys,
    visibleColumns,
    toggleColumn,
    reorderColumn,
    isRefreshing,
    handleRefreshClick,
  } = props;
  const { tr } = useI18n();
  const hasHelp = props.help !== undefined;

  const barFields =
    props.filters && !props.filters.render && props.filterDefinition
      ? dataTableFilterBarFields(
          props.filters.fields,
          props.filterDefinition,
          // Under `headerPopup` a column's filter lives in its header alone:
          // not on the bar, not in its Filter menu, not in the phone dialog.
        ).filter((field) => !(props.headerPopup && field.column))
      : undefined;

  // Saving by name is the reader's own act: it needs somewhere to write, not
  // the `persist.filters` facet, which is about the last filters used.
  const hasDialog = useHasDialogProvider();
  const saved =
    hasDialog &&
    props.persistenceKey &&
    form &&
    props.filters &&
    props.filterDefinition
      ? {
          form,
          definition: props.filterDefinition,
          fields: dataTableFilterBarFields(
            props.filters.fields,
            props.filterDefinition,
          ),
          persistenceKey: props.persistenceKey,
          persistenceStorage: props.persistenceStorage,
        }
      : undefined;

  // Presets, Share and Clear, at the end of the bar's Filter menu, or in a menu of
  // their own when the bar draws none.
  const filterActions = {
    activeCount: activeFilterCount,
    canReset: props.canResetFilters,
    onShare: canShare ? shareFilters : undefined,
    onReset: resetFilters,
    saved,
  };
  const barHasMenu = Boolean(barFields?.some(isDataTableFilterAddable));

  /**
   * The filter controls, in either place. With `render`, the caller draws
   * them and the bar is not mounted; without it, the table draws the bar from
   * `fields`.
   */
  const filterControls = (variant: "bar" | "dialog") => {
    if (!props.filters || !form) return null;
    if (props.filters.render) return props.filters.render(form);
    if (!barFields) return null;
    return (
      <DataTableFilterBar
        form={form}
        fields={barFields}
        actions={showActionsMenu ? filterActions : undefined}
        variant={variant}
      />
    );
  };

  // Against the filters, taking the room they leave. On a phone they are in
  // the dialog, so it opens the row, before the sort button: a button that
  // comes and goes with the rows would otherwise move it.
  const afterFilters = props.afterFilters && (
    <div
      data-slot="data-table-after-filters"
      className="flex grow items-center gap-2 self-center"
    >
      {props.afterFilters}
    </div>
  );

  return (
    // `bg-muted`, paired with the pagination footer below: the filter bar
    // and the footer are the table's chrome and bracket it top and
    // bottom, so they sit one step off the page while the table itself
    // (header included) stays on it. They were `bg-card`, pure white in
    // light, the same colour as the page, so neither had an edge.
    //
    // The controls need an explicit fill because of that. shadcn ships
    // inputs and select triggers `bg-transparent` in light and only fills
    // them in dark (`dark:bg-input/30`): the light case assumes a white
    // page, where transparent already reads as a white field. On this bar
    // it does not: they would take the muted grey and the border alone
    // would have to say "input". Scoped here rather than to the
    // primitives, whose transparent light fill is right everywhere
    // else.
    //
    // `bg-background` suits both modes: white against the muted bar in
    // light, near-black in dark, so the control reads as a well sunk
    // into the chrome either way. The `dark:` copy is not redundant:
    // the primitives ship `dark:bg-input/30` at (0,2,0), a translucent
    // WHITE wash that leaves the field lighter than the bar. Only the
    // dark-scoped rule (0,3,0) outranks it, and without it the two
    // controls disagreed: the trigger went dark, the input stayed light.
    //
    // ⚠️ **`date-trigger` is named, and it is not a third spelling of
    // the same thing.** `:is(input,[role=combobox])` describes the two
    // shapes a field happened to have when this was written, and a
    // calendar is neither: `ControlDate` and `ControlDateRange` open a
    // POPOVER, so their trigger is a plain button with no combobox role
    // to match on. It therefore kept the primitives' own
    // `dark:bg-input/30` and sat LIGHTER than the bar while every select
    // beside it sat darker - measured on Admin > Audit log, `oklab(1 0 0
    // / 0.045)` against the selects' opaque `oklch(0.145 0 0)`. Light
    // mode had it the other way round, the calendar taking the muted
    // grey. That is what #Q2295 reported, and what #Q2282 and #Q2283
    // could not reach: they made the date controls draw the kit's
    // trigger, and this bar was still addressing fields by tag and role
    // rather than by what they are.
    //
    // The canonical list of field surfaces is the hover-border rule in
    // `styles.css`, which enumerates the same slots. Add a field shape
    // there and it belongs here too.
    //
    // The `--bevel` line, laid just inside the bar's own top border,
    // the same fold the header and the footer carry. This one is the
    // top edge of the whole table block, so it is the one that decides
    // whether the block sits ON the page or IN it.
    <div
      className={cn(
        "[&_:is(input,[role=combobox],[data-slot=date-trigger])]:bg-background dark:[&_:is(input,[role=combobox],[data-slot=date-trigger])]:bg-background chrome flex flex-wrap items-end gap-2 rounded-md rounded-b-none border p-2",
        // What wraps under the filters keeps to the end of the row.
        props.afterFilters && "justify-end",
        props.className,
      )}
    >
      {/*
        `leading` opens the row, before the search, and is centred like
        `toolbar` for the same reason: it carries no label of its own. On a
        phone it stays here too, so it still sits before the button that
        opens the filter dialog.
      */}
      {props.leading && (
        <div className="flex min-w-0 items-center gap-2 self-center">
          {props.leading}
        </div>
      )}
      {isMobile && afterFilters}
      {isMobile && props.mobileFeed && props.mobileSortControl && (
        <div className="self-center">{props.mobileSortControl}</div>
      )}
      {props.filters && form && !isMobile ? (
        <form
          {...form.props}
          className={cn(
            "flex min-w-[13.2rem] flex-wrap items-end gap-2 self-stretch",
            // With `afterFilters`, the form is as wide as its filters and
            // that slot takes the free room, so it starts where they end.
            // `me-auto` keeps the form at the start when it is alone on a
            // line, under the bar's `justify-end`.
            props.afterFilters ? "me-auto" : "flex-1",
          )}
        >
          {filterControls("bar")}
        </form>
      ) : (
        !props.afterFilters && <div className="flex flex-1" />
      )}
      {!isMobile && afterFilters}
      {/*
        `self-center`, against the bar's own `items-end`.

        The bar bottom-aligns because a filter Control may carry a label,
        and a row of labelled controls has to line up on the inputs rather
        than on the top of the tallest label. Everything to the right of
        the filters is a bare control with no label of its own, so
        inheriting that baseline pinned it to the bottom of whatever the
        filter area happened to measure: a "New" button sitting low
        against a labelled select, moving as soon as a filter gained or
        lost its label.

        Centring only the trailing content keeps the filter row's own
        alignment intact and makes the actions independent of it.
      */}
      {props.sortControl && (
        <div className="self-center">{props.sortControl}</div>
      )}
      {props.toolbar && <div className="self-center">{props.toolbar}</div>}
      <TooltipProvider>
        <div className="flex items-center gap-1 self-center">
          {props.actions?.length ? (
            <>
              {props.actions.map((action) => {
                const ActionIcon = action.icon;
                if (action.primary) {
                  // The visible label is the tooltip, so there is
                  // none. `aria-label` keeps the accessible name once
                  // the label collapses below `sm`; `h-9` lines the
                  // button up with the ghost icons beside it.
                  return (
                    <Button
                      key={action.label}
                      type="button"
                      size="sm"
                      className={cn("h-9 px-3", action.className)}
                      aria-label={action.label}
                      disabled={action.disabled}
                      loading={action.loading}
                      onClick={action.onClick}
                    >
                      <ActionIcon
                        className={cn("size-4", action.iconClassName)}
                      />
                      <span className="hidden sm:inline">{action.label}</span>
                    </Button>
                  );
                }
                // An icon alone says nothing, so its tooltip must open even
                // while the action is disabled, which is when a reader most
                // wants to know what it is. A native `disabled` button gets
                // no pointer events and never opens one:
                // `focusableWhenDisabled` renders `aria-disabled` instead
                // (Base UI still swallows the click), and the classes put
                // back the pointer and the disabled look the Button's
                // `aria-disabled:pointer-events-none` and `disabled:` styles
                // would otherwise take away, keep a loading action's progress
                // cursor, and stop the press-down nudge, which keys on the
                // native `:disabled` and would promise a click (#Q5264).
                return (
                  <Tooltip key={action.label}>
                    <TooltipTrigger
                      render={
                        <Button
                          type="button"
                          size="sm"
                          variant="minimal"
                          className={cn(
                            "h-9 w-9 p-0 aria-disabled:pointer-events-auto aria-disabled:opacity-50 aria-disabled:not-aria-busy:cursor-not-allowed aria-disabled:active:translate-y-0",
                            action.className,
                          )}
                          aria-label={action.label}
                          focusableWhenDisabled
                          disabled={action.disabled}
                          loading={action.loading}
                          onClick={action.onClick}
                        />
                      }
                    >
                      <ActionIcon
                        className={cn("size-4", action.iconClassName)}
                      />
                    </TooltipTrigger>
                    <TooltipContent>
                      {action.tooltip ?? action.label}
                    </TooltipContent>
                  </Tooltip>
                );
              })}
              {(showColumnPicker ||
                showActionsMenu ||
                hasHelp ||
                (isMobile && props.mobileFeed && props.hasCheckbox)) && (
                <span
                  aria-hidden
                  className="bg-border mx-1 h-5 w-px self-center"
                />
              )}
            </>
          ) : null}
          {isMobile &&
            props.mobileFeed &&
            props.hasCheckbox &&
            props.onSelectModeChange && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      type="button"
                      size="sm"
                      variant="minimal"
                      className={cn(
                        "h-9 w-9 p-0",
                        props.selectMode && "bg-hover text-foreground",
                      )}
                      aria-label={tr("dataTable.selectMode", {
                        default: "Select rows",
                      })}
                      aria-pressed={Boolean(props.selectMode)}
                      data-slot="data-table-select-toggle"
                      onClick={() =>
                        props.onSelectModeChange?.(!props.selectMode)
                      }
                    />
                  }
                >
                  <ListChecks className="size-4" />
                </TooltipTrigger>
                <TooltipContent>
                  {tr("dataTable.selectMode", { default: "Select rows" })}
                </TooltipContent>
              </Tooltip>
            )}
          {isMobile && props.filters && form && (
            <DataTableFilterDialog
              form={form}
              activeCount={activeFilterCount}
              canReset={props.canResetFilters}
              onReset={resetFilters}
              onShare={canShare ? shareFilters : undefined}
              saved={saved}
            >
              {filterControls("dialog")}
            </DataTableFilterDialog>
          )}
          {showColumnPicker && !(isMobile && props.mobileFeed) && (
            <DataTableColumnPicker<T>
              columns={props.columns}
              order={orderedKeys}
              visible={visibleColumns}
              onToggle={toggleColumn}
              onReorder={reorderColumn}
            />
          )}
          {/*
            Desktop only. On a phone the same actions live in the filter
            dialog, beside the controls they act on, and a second copy out
            here would spend a slot of the very row that dialog exists to
            shorten.

            And only for a bar with no Filter menu, which ends with the same
            items.

            A table that cannot be linked gets the menu too, holding Clear
            alone: the bare icon button this replaced spends most of its
            life disabled, and a greyed icon carries no words saying what it
            would have done. See `DataTableFilterMenu`.
          */}
          {showActionsMenu && props.filters && !isMobile && !barHasMenu && (
            <DataTableFilterMenu {...filterActions} />
          )}
          {showActionsMenu && (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    size="sm"
                    variant="minimal"
                    className="h-9 w-9 p-0"
                    aria-label={tr("dataTable.refresh", {
                      default: "Refresh",
                    })}
                    disabled={isRefreshing}
                    onClick={handleRefreshClick}
                  />
                }
              >
                <RefreshCw
                  className={cn("size-4", isRefreshing && "animate-spin")}
                />
              </TooltipTrigger>
              <TooltipContent>
                {tr("dataTable.refresh", { default: "Refresh" })}
              </TooltipContent>
            </Tooltip>
          )}
          {/*
            Last, after refresh: the explanation of the page is read once and
            then left alone, so it takes the end of the row rather than a slot
            between the controls a reader keeps reaching for.
          */}
          {hasHelp && <DataTableHelpButton>{props.help}</DataTableHelpButton>}
        </div>
      </TooltipProvider>
    </div>
  );
};
