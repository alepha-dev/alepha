import * as React from "react";

void React;

import { ClientOnly, useAlepha } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Table, TableHeader } from "../core/Table.tsx";
import { useIsMobile } from "../core/useIsMobile.ts";
import { useToast } from "../core/useToast.tsx";
import { cn } from "../core/utils.ts";
import type { DataTableBaseProps } from "./dataTableBaseProps.ts";
import { DataTableBody } from "./DataTableBody.tsx";
import { DataTableBulkBar } from "./DataTableBulkBar.tsx";
import { DATA_TABLE_CELL_PADDING } from "./dataTableCellPadding.ts";
import { DataTableCompactPager } from "./DataTableCompactPager.tsx";
import type { DataTableFilterBarField } from "./DataTableFilterBar.tsx";
import { dataTableFilterBarFields } from "./dataTableFilterFields.ts";
import { DataTableFooter, PAGE_SIZES } from "./DataTableFooter.tsx";
import { DataTableHeaderFilter } from "./DataTableHeaderFilter.tsx";
import { DataTableHeaderPopup } from "./DataTableHeaderPopup.tsx";
import { DataTableHeaderRow } from "./DataTableHeaderRow.tsx";
import { DataTableKeyHints } from "./DataTableKeyHints.tsx";
import { DataTableMobileList } from "./DataTableMobileList.tsx";
import { DataTableMobileSelectBar } from "./DataTableMobileSelectBar.tsx";
import { DataTableMobileSortButton } from "./DataTableMobileSortButton.tsx";
import {
  persistedColumns,
  persistedOrder,
  persistedSize,
  persistedSort,
} from "./dataTablePersistence.ts";
import { DataTablePresetRail } from "./DataTablePresetRail.tsx";
import { isEmptyFilterValue } from "./dataTablePresets.ts";
import { DataTablePresetStrip } from "./DataTablePresetStrip.tsx";
import { fitColumnsToWidth } from "./dataTablePriority.ts";
import { DataTableSortMenuButton } from "./DataTableSortMenuButton.tsx";
import { DATA_TABLE_SQUARE_RIGHT } from "./dataTableSquareRight.ts";
import { DataTableSummaryPanel } from "./DataTableSummaryPanel.tsx";
import { DataTableToolbar } from "./DataTableToolbar.tsx";
import type {
  DataTableCellContext,
  DataTableFilterFields,
  DataTableNoFilterFields,
  DataTableSource,
  DataTableStatCard,
  BulkActionContext,
  ColumnDef,
  RowActionContext,
} from "./dataTableTypes.ts";
import { cleanFilterValues } from "./queryFilters.ts";
import { useDataTableColumns } from "./useDataTableColumns.ts";
import { useDataTableData } from "./useDataTableData.ts";
import { useDataTableFilterForm } from "./useDataTableFilterForm.ts";
import { useDataTableFilterVisibility } from "./useDataTableFilterVisibility.ts";
import { useDataTableKeyboard } from "./useDataTableKeyboard.ts";
import { useDataTableRefresh } from "./useDataTableRefresh.ts";
import { useDataTableSummary } from "./useDataTableSummary.ts";
import { useDataTableWake } from "./useDataTableWake.ts";
import { useElementWidth } from "./useElementWidth.ts";
import { useOptimisticRows } from "./useOptimisticRows.ts";
import { useTableSelection } from "./useTableSelection.ts";

export type DataTableProps<
  T,
  F extends DataTableFilterFields = DataTableNoFilterFields,
> = DataTableBaseProps<T, F> & DataTableSource<T, F>;

/**
 * A data table: server-side or static rows, sorting, filters, row and bulk
 * actions, persisted preferences.
 *
 * `T` is the row. `F` is the type of `filters.fields`, written as
 * `typeof filterFields` beside the row type, which is what types `fetch`'s
 * filters, the `data` predicate, `initialValues`, `seedValues` and
 * `fromQuery`. It defaults to no filters at all, so a table given `fields`
 * without it does not compile.
 */
export const DataTable = <
  T,
  const F extends DataTableFilterFields = DataTableNoFilterFields,
>(
  props: DataTableProps<T, F>,
) => {
  /**
   * The props, with their filters read untyped. The parts below enumerate
   * filter keys at runtime and never read one by name, so the type of `F` is
   * the call site's business and one cast here keeps it out of every hook.
   */
  const untyped = props as unknown as DataTableProps<T, DataTableFilterFields>;

  /**
   * `persistenceKey`, once per facet.
   *
   * A facet that is off gets `undefined`, which is the same value every
   * persistence helper here already treats as "do not store" - so turning one
   * off takes the branch a table with no key has always taken, rather than a
   * new one. That is what keeps the default behaviour of `persistenceKey`
   * exactly as it was: with `persist` absent, all three of these ARE
   * `props.persistenceKey`.
   *
   * Primitives, so they go straight into the dependency arrays and `useState`
   * initializers below without giving any of them a new identity per render.
   */
  const filtersKey =
    props.persist?.filters === false ? undefined : props.persistenceKey;
  const columnsKey =
    props.persist?.columns === false ? undefined : props.persistenceKey;
  const sortKey =
    props.persist?.sort === false ? undefined : props.persistenceKey;
  // `pageSizes={[]}` hides the picker, and with it the reader's say in the
  // size: a size stored while the picker was still there must not outlive
  // it, or a reader who once chose 50 is stuck at 50 with no control left to
  // change it. The call site's `defaultSize` is the size, full stop.
  const sizeKey =
    props.pageSizes?.length === 0 ? undefined : props.persistenceKey;

  // State, not a constant. It was `props.defaultSize ?? 20` read once, so a
  // reader had no way to see more rows than the call site had decided for
  // them. Already in `load`'s dependency array, so changing it refetches.
  const [size, setSize] = useState<number>(() =>
    persistedSize(sizeKey, props.defaultSize, props.persistenceStorage),
  );
  const alepha = useAlepha();
  const { tr } = useI18n();
  const toast = useToast();
  /**
   * The whole of the phone layout, and deliberately one switch rather than a
   * scattering of `max-md:` classes: the filter controls have to be rendered
   * in exactly ONE of the two places (see `DataTableFilterDialog`), which
   * CSS cannot express. Everything else below the breakpoint follows the same
   * flag so the two halves of the layout cannot disagree.
   *
   * Safe against hydration because the whole table sits inside `ClientOnly`,
   * and `useIsMobile` reads the same `MediaQueryList` it subscribes to.
   */
  const isMobile = useIsMobile();
  const isMobileFeed = isMobile && props.mobileLayout !== "table";
  const [selectMode, setSelectMode] = useState(false);

  const { form, definition: filterDefinition } = useDataTableFilterForm({
    props: untyped,
    filtersKey,
    alepha,
  });

  // `filters.onChange` (#Q3779): every value on mount, then after each
  // change. Read through a ref so a new callback each render neither
  // resubscribes nor fires.
  const onFiltersChange = useRef(untyped.filters?.onChange);
  onFiltersChange.current = untyped.filters?.onChange;
  // The current filter values as state too, so a summary tile standing for
  // some of them (`DataTableStatCard.filter`) redraws pressed or not.
  const [filterValues, setFilterValues] = useState<Record<string, unknown>>(
    () => ({
      ...form?.currentValues,
    }),
  );
  useEffect(() => {
    if (!form) return;
    onFiltersChange.current?.({ ...form.currentValues });
    // No `setFilterValues` here: the state starts from the form's values,
    // and every change after that comes through the event below.
    return alepha.events.on("form:changed", (event) => {
      if (event.id !== form.id) return;
      onFiltersChange.current?.({ ...form.currentValues });
      setFilterValues({ ...form.currentValues });
    });
  }, [alepha, form]);

  const filterVisibility = useDataTableFilterVisibility({
    definition: filterDefinition,
    filtersKey,
    persistenceStorage: props.persistenceStorage,
  });

  // The filters that sit in a column's header, by column: the first field
  // naming a column wins it. Only for the bar the table draws itself - a
  // caller's `filters.render` owns where its filters go, and the bar's rule
  // that a set filter shows on it is what makes a header filter safe.
  const headerFilters: Record<string, DataTableFilterBarField> = {};
  // Under `headerPopup`, every field naming a column, so a `min` / `max`
  // pair lands in one popup.
  const popupFilters: Record<string, DataTableFilterBarField[]> = {};
  if (untyped.filters && !untyped.filters.render && filterDefinition) {
    for (const field of dataTableFilterBarFields(
      untyped.filters.fields,
      filterDefinition,
    )) {
      if (!field.column || field.hidden) continue;
      if (!(field.column in headerFilters)) headerFilters[field.column] = field;
      const fields = (popupFilters[field.column] ??= []);
      const ranged = field.range !== undefined;
      if (fields.length === 0 || (ranged && fields.every((f) => f.range))) {
        fields.push(field);
      }
    }
  }
  const headerPopup = props.headerPopup
    ? (columnKey: string, def: ColumnDef<T>) => {
        const fields = form ? (popupFilters[columnKey] ?? []) : [];
        if (fields.length === 0 && !def.sortable) return undefined;
        const field = def.sortKey ?? columnKey;
        return (
          <DataTableHeaderPopup
            form={form ?? undefined}
            label={def.label}
            hinted={Boolean(def.hint)}
            fields={fields}
            sortable={Boolean(def.sortable)}
            sorted={sort?.field === field ? sort.direction : null}
            onSort={(direction) => setSortTo(columnKey, def, direction)}
          />
        );
      }
    : undefined;
  const headerFilter = (columnKey: string) => {
    const field = headerFilters[columnKey];
    if (!field || !form) return undefined;
    return (
      <DataTableHeaderFilter
        form={form}
        field={field}
        shown={filterVisibility.shown}
        onShownChange={filterVisibility.setShown}
      />
    );
  };

  const {
    page,
    setPage,
    sizeForm,
    sort,
    setSort,
    data: serverData,
    meta,
    rowFilters,
    groupCounts,
    firstLoad,
    loadedRequestId,
    lastRequestId,
    isStatic,
    refreshKey,
    setRefreshKey,
    isRefreshing,
    setIsRefreshing,
    toggleSort,
    setSortTo,
    applySort,
  } = useDataTableData({
    props: untyped,
    size,
    setSize,
    sortKey,
    form,
    alepha,
  });

  // `onPage`: the page on screen and how many there are, whenever either
  // moves. Through a ref so an inline callback does not re-fire it.
  const onPageRef = useRef(props.onPage);
  onPageRef.current = props.onPage;
  const totalPages = meta?.totalPages ?? 0;
  useEffect(() => {
    onPageRef.current?.({ page, totalPages });
  }, [page, totalPages]);

  const {
    refresh,
    reload,
    handleRefreshClick,
    resetFilters,
    canShare,
    shareFilters,
  } = useDataTableRefresh({
    props: untyped,
    form,
    filterKeys: filterDefinition?.keys ?? [],
    resetShownFilters: filterVisibility.resetShown,
    filtersKey,
    alepha,
    toast,
    tr,
    setPage,
    setRefreshKey,
    setIsRefreshing,
  });

  const summary = useDataTableSummary({
    summary: untyped.summary,
    persistenceKey: props.persistenceKey,
    persistenceStorage: props.persistenceStorage,
    refreshKey,
    form,
    alepha,
  });

  // -- Row identity ----------------------------------------------------------

  /**
   * A row's key, in order of preference: the caller's `rowKey`, the row's own
   * `id`, then where the row sits.
   *
   * The last one used to be `Math.random()`, which is not an identity at all.
   * Every render produced a new key, so React saw every id-less row as a new
   * row and remounted it: focus in an inline input was lost the moment
   * anything else re-rendered, and the list re-animated on every keystroke.
   * Selection was broken by the same thing - `selection.has(rowKey(item))`
   * compared against a key generated one render earlier, so it never matched.
   */
  /**
   * A row's key from the row alone, so a row redrawn by an optimistic patch
   * (a new object) keeps the key of the one it replaces.
   */
  const keyOf = useCallback(
    (item: T, index: number): string => {
      if (props.rowKey) return props.rowKey(item);
      const id = (item as { id?: unknown })?.id;
      // Coercion at a boundary: the value is a form/route/chart primitive
      // whose declared type is wider than what can reach here.
      // oxlint-disable-next-line typescript/no-base-to-string -- a coercion at a boundary, see the comment above
      return id != null ? String(id) : `page-${page}-row-${index}`;
    },
    [page, props.rowKey],
  );

  const serverRowKeys = useMemo(
    () => serverData.map((item, index) => keyOf(item, index)),
    [serverData, keyOf],
  );

  // -- Optimistic overlay ----------------------------------------------------

  const serverKeyByItem = useMemo(() => {
    const map = new Map<T, string>();
    serverData.forEach((item, index) => map.set(item, serverRowKeys[index]));
    return map;
  }, [serverData, serverRowKeys]);

  const overlayKey = useCallback(
    (item: T) => serverKeyByItem.get(item) ?? keyOf(item, -1),
    [serverKeyByItem, keyOf],
  );

  const overlay = useOptimisticRows<T>({
    data: serverData,
    rowKeys: serverRowKeys,
    rowKey: overlayKey,
    loadedRequestId,
    lastRequestId,
    reload,
    isStatic,
  });
  const data = overlay.data;
  const rowKeys = overlay.rowKeys;

  /**
   * Selection asks for a key by item, not by index. Every item it can ask
   * about is one of `data`'s, so a lookup keyed on identity covers it without
   * an O(n) scan per call.
   */
  const rowKeyByItem = useMemo(() => {
    const map = new Map<T, string>();
    data.forEach((item, index) => map.set(item, rowKeys[index]));
    return map;
  }, [data, rowKeys]);

  const rowKey = useCallback(
    (item: T): string => rowKeyByItem.get(item) ?? "",
    [rowKeyByItem],
  );

  // -- Selection -------------------------------------------------------------

  const {
    selection,
    selectedItems,
    selectableCount,
    allSelected,
    someSelected,
    toggleRow,
    toggleAll,
    clearSelection,
  } = useTableSelection(data, rowKey, props.isRowSelectable);

  // Back on the tab: a background reload, unless the rows are fresh or the
  // reader is mid-selection or mid-edit (#Q4069).
  const rootRef = useRef<HTMLDivElement | null>(null);
  // The root as state too, for the width `ColumnDef.priority` reads: the
  // table mounts under `ClientOnly`, after this hook's first effect.
  const [rootElement, setRootElement] = useState<HTMLDivElement | null>(null);
  const setRoot = useCallback((element: HTMLDivElement | null) => {
    rootRef.current = element;
    setRootElement(element);
  }, []);
  useDataTableWake({
    enabled: props.refreshOnFocus === true && !isStatic,
    loadedRequestId,
    freshMs: 10_000,
    selecting: selection.size > 0,
    root: rootRef,
    reload,
  });

  // The bulk actions offered for THIS selection: an action's `visible`
  // predicate reads the selected rows. Computed once, here, so the pill's
  // contents and the pill's own presence come from the same list.
  const visibleBulkActions = useMemo(
    () =>
      (props.bulkActions ?? []).filter(
        (action) => action.visible?.(selectedItems) ?? true,
      ),
    [props.bulkActions, selectedItems],
  );

  const {
    allColumnKeys,
    visibleColumns,
    setVisibleColumns,
    orderedKeys,
    setColumnOrder,
    moveColumn,
    reorderColumn,
    toggleColumn,
    orderAnnouncement,
  } = useDataTableColumns({ props: untyped, columnsKey, tr });

  /**
   * ⚠️ A changed `persistenceKey` is a changed SCOPE, and this is where that
   * is handled.
   *
   * Every caller encodes its scope in that key - `lor.activity.${project.id}`,
   * `lor.epics.${project.id}` - so switching project changes it. Nothing acted
   * on that before, and `load` re-runs only on `[page, size, sortParam,
   * refreshKey, form, alepha]`, none of which a project switch touches. The
   * router does not remount on a param-only navigation either, so the table
   * kept serving the PREVIOUS project's rows under the new project's name
   * (feedback #2096).
   *
   * `refreshKey` is bumped rather than relying on the re-read: two projects
   * can share a stored sort and size, and then no dependency of `load` would
   * change and nothing would refetch. That equality is the bug's whole
   * mechanism, so the refetch cannot be a side effect of the values moving.
   *
   * ⚠️ Adjusted during RENDER, not in an effect, and that is load-bearing.
   * React re-renders before committing this, so no frame, no fetch and no
   * effect ever sees the OUTGOING scope's state under the INCOMING key. The
   * sort used to be written by an effect keyed on `persistenceKey`, which
   * would have stored the project you just left over the one you just
   * opened; every write is now the reader's own act.
   *
   * ⚠️ `props.fetch` is still NOT a dependency of `load`. That is the loop
   * `fetchRef` exists to prevent, and several callers write a store atom from
   * inside their fetcher.
   *
   * Filter VALUES are deliberately not reset here: `useForm` captures its
   * `initialValues` once, so resetting them is form surgery rather than a
   * state assignment. They are also not clobbered - the filter-persist effect
   * writes only on `form:changed` / `form:submit:success`, never on mount - so
   * the stored filters of the project you left stay its own.
   */
  const scopeRef = useRef(props.persistenceKey);
  if (scopeRef.current !== props.persistenceKey) {
    scopeRef.current = props.persistenceKey;
    setPage(0);
    const storage = props.persistenceStorage;
    setSize(persistedSize(sizeKey, props.defaultSize, storage));
    setSort(persistedSort(sortKey, props.defaultSort, storage));
    setVisibleColumns(persistedColumns(columnsKey, props.columns, storage));
    // Same render pass as the rest, and for the identical reason: the effects
    // keyed on `persistenceKey` fire in one flush, so an order left behind
    // here would be written back under the INCOMING key.
    setColumnOrder(persistedOrder(columnsKey, props.columns, storage));
    // Which filters are on the bar is the scope's too, and read here for the
    // same reason: the project just opened must not show the bar of the one
    // just left.
    filterVisibility.rereadShown(filtersKey);
    // The panel's open state is the scope's like the size is, and its cards
    // are the scope's figures: they go now, and the bump below refetches.
    summary.resetScope(props.persistenceKey);
    // The selection is the scope's rows: a bulk action after the switch must
    // not receive rows of the project just left, off screen by now.
    clearSelection();
    setSelectMode(false);
    setRefreshKey((k) => k + 1);
  }

  // -- Render ---------------------------------------------------------------

  // The reader's order, not the declaration's.
  const cols = orderedKeys.map((key) => [key, props.columns[key]!]) as Array<
    [string, ColumnDef<T>]
  >;
  const readerVisibleCols = cols.filter(([key]) => visibleColumns.has(key));
  // The reader's columns, less those whose `priority` the table's width
  // sheds: the picker's state is left as it is. In mobile Semantic Feed List
  // mode columns stack vertically, so width-based priority shedding is skipped.
  const hasPriorities =
    !isMobileFeed &&
    Object.values(props.columns).some((def) => def.priority !== undefined);
  const tableWidth = useElementWidth(rootElement, hasPriorities);
  const visibleCols = isMobileFeed
    ? readerVisibleCols
    : fitColumnsToWidth(readerVisibleCols, tableWidth, props.priorityWidths);
  const hasCheckbox = Boolean(props.bulkActions?.length);
  const selectAllDisabled = selectableCount === 0;
  const selecting = selectMode || selection.size > 0;
  const hasRowActions = Boolean(props.rowActions);

  const hasCheckboxRef = useRef(hasCheckbox);
  if (hasCheckboxRef.current !== hasCheckbox) {
    hasCheckboxRef.current = hasCheckbox;
    if (!hasCheckbox && (selection.size > 0 || selectMode)) {
      clearSelection();
      setSelectMode(false);
    }
  }

  const keyboard = useDataTableKeyboard<T>({
    keyboard: props.keyboard,
    root: rootRef,
    data,
    rowKeys,
    onRowClick: props.onRowClick,
    canSelect: hasCheckbox,
    isRowSelectable: props.isRowSelectable,
    toggleRow,
  });

  const rowCtx: RowActionContext<T> = useMemo(
    () => ({ refresh, reload, clearSelection, optimistic: overlay.optimistic }),
    [refresh, reload, clearSelection, overlay.optimistic],
  );
  const bulkCtx: BulkActionContext<T> = useMemo(
    () => ({ refresh, reload, clearSelection, optimistic: overlay.optimistic }),
    [refresh, reload, clearSelection, overlay.optimistic],
  );

  /**
   * How many filters currently narrow the list: a count rather than the
   * boolean this used to be, because on a phone the bar is behind a button
   * and the trigger's badge is the only thing that says the table is
   * filtered at all.
   */
  const activeFilterCount = useMemo(() => {
    if (!props.filters || !form) return 0;
    return Object.keys(cleanFilterValues(form.currentValues ?? {})).length;
  }, [props.filters, form, refreshKey]);
  const hasActiveFilters = activeFilterCount > 0;
  /**
   * Whether the filters are the table's declared default view
   * (`initialValues`), such as an inbox that opens on `status: open`. An
   * empty page there means the list has nothing, so its `emptyMessage`
   * still applies (#Q3820): only a filter the reader set is a "no match".
   */
  const filtersAtDefault = useMemo(() => {
    if (!props.filters || !form) return true;
    const canonical = (values: Record<string, unknown>) => {
      const clean = cleanFilterValues(values);
      return JSON.stringify(
        Object.keys(clean)
          .sort()
          .map((key) => [key, clean[key]]),
      );
    };
    return (
      canonical(form.currentValues ?? {}) ===
      canonical((props.filters.initialValues ?? {}) as Record<string, unknown>)
    );
  }, [props.filters, form, refreshKey]);

  // What every cell is told beside its row: the search the rows on screen
  // answer, from the first `preset: "search"` field holding one.
  const searchKey = Object.entries(props.filters?.fields ?? {}).find(
    ([, field]) => field.preset === "search",
  )?.[0];
  const rowSearch = searchKey ? rowFilters?.[searchKey] : undefined;
  const cellContext: DataTableCellContext = {
    search:
      typeof rowSearch === "string" && rowSearch.trim() !== ""
        ? rowSearch.trim()
        : undefined,
  };
  /**
   * Whether Reset filters would change anything: a value set, or a bar that
   * is not the one the table declares. Not the count alone, or a reader who
   * removed a default filter would have no way to bring it back.
   */
  const canResetFilters =
    hasActiveFilters || filterVisibility.differsFromDeclaration;

  // The empty state is showing, as opposed to the skeleton that also renders
  // on `data.length === 0`. Read by the `<Table>` height as well as the body,
  // so the two cannot disagree.
  const isEmptyState = !firstLoad && data.length === 0;

  // A node that draws nothing is no help and no content: the `?` and the
  // band would open on an empty card. Decided here, once, and handed down
  // as `undefined` when it is empty.
  const hasHelp =
    props.help != null && props.help !== false && props.help !== "";
  const showToolbar =
    !props.hideToolbar &&
    (Boolean(props.filters) ||
      Boolean(props.leading) ||
      Boolean(props.toolbar) ||
      Boolean(props.sortMenu?.items.length) ||
      Boolean(props.actions?.length) ||
      hasHelp ||
      !props.hideColumnPicker ||
      !props.hideActionsMenu);
  // Drawn while a first fetch is out (its placeholders), and after that only
  // with something in it: a summary with no card and no content is no band.
  // A function is called on every render, which only builds its element: the
  // panel mounts it while open, and the counter is what tells it to reload.
  const rawSummaryContent = props.summary?.content;
  const summaryContent =
    typeof rawSummaryContent === "function"
      ? rawSummaryContent({ refreshKey })
      : rawSummaryContent;
  const hasSummaryContent =
    summaryContent != null && summaryContent !== false && summaryContent !== "";
  const showSummary =
    Boolean(props.summary) &&
    (summary.cards === undefined ||
      summary.cards.length > 0 ||
      hasSummaryContent);
  // `density="compact"` defaults the padding to `small` and the type to
  // `text-xs`; an explicit `cellPadding` keeps the padding half its own.
  const compact = props.density === "compact";
  const cellPadding =
    DATA_TABLE_CELL_PADDING[
      props.cellPadding ?? (compact ? "small" : "normal")
    ];
  const squareRight = props.squareRight
    ? DATA_TABLE_SQUARE_RIGHT[`${props.squareRight}`]
    : undefined;
  // `flat` drops the outer frame and keeps the lines between the bands: the
  // toolbar keeps its bottom border, the footer its top one, and the rows
  // lose the sides. Applied after `squareRight`, which has nothing left to
  // square once the corners are gone.
  const flatTop = props.flat && "rounded-none border-x-0 border-t-0";
  const flatRows =
    props.flat && "rounded-none border-x-0 border-t-0 border-b-0";
  const flatBottom = props.flat && "rounded-none border-x-0 border-b-0";
  // The footer holds two controls, the size picker and the page links, and
  // the count beside them. A table that hid the picker (`pageSizes={[]}`)
  // and fits on one page has neither, and "Page 1 of 1" alone is a bar
  // saying nothing, so it goes. The links' condition is the footer's own.
  // `pagination={false}` holds for static rows only: a fetched table is
  // paged by the server, and hiding its pager would hide rows.
  const unpaged = props.pagination === false && Boolean(props.data);
  // `"compact"` swaps the footer for the small pager under the rows, for a
  // static and a fetched table alike: rows stay reachable, the band goes.
  const compactPager = props.pagination === "compact";
  const showFooter =
    !unpaged &&
    !compactPager &&
    ((props.pageSizes ?? PAGE_SIZES).length > 0 ||
      Boolean(meta?.totalPages && meta.totalPages > 1));
  const showColumnPicker = !props.hideColumnPicker && allColumnKeys.length > 0;
  const showActionsMenu = !props.hideActionsMenu;

  // The presets rail (`filters.presets`) sits beside the table from `md` up;
  // on a phone it becomes a horizontally scrollable pill strip above the
  // toolbar so one-tap lifecycle presets remain reachable.
  const presets = untyped.filters?.presets;
  const hasPresets = Boolean(
    presets && presets.items.length > 0 && form && filterDefinition,
  );
  const applyPreset = (
    preset: NonNullable<typeof presets>["items"][number],
  ) => {
    if (!form || !filterDefinition) return;
    const values = preset.values as Record<string, unknown>;
    const inputs = form.input as unknown as Record<
      string,
      { set?: (value: unknown) => void } | undefined
    >;
    const kept = filterDefinition.kept;
    const current = (form.currentValues ?? {}) as Record<string, unknown>;
    // Every key but the kept ones (`keepOnPreset`), so a preset is
    // the whole filter: what it does not name is cleared, the way
    // Reset filters clears it.
    for (const key of filterDefinition.keys) {
      if (kept.includes(key)) continue;
      inputs[key]?.set?.(values[key]);
    }
    // The bar then shows the preset's filters, and a kept one still
    // holding a value, and nothing else.
    filterVisibility.setShown(
      [
        ...Object.keys(values).filter(
          (key) => !kept.includes(key) && !isEmptyFilterValue(values[key]),
        ),
        ...kept.filter((key) => !isEmptyFilterValue(current[key])),
      ].filter((key) => filterDefinition.modes[key] !== "locked"),
      true,
    );
  };
  const rail =
    hasPresets && !isMobile ? (
      <DataTablePresetRail
        form={form!}
        keys={filterDefinition!.keys}
        kept={filterDefinition!.kept}
        presets={presets!}
        onApply={applyPreset}
        onAll={resetFilters}
        className={cn(
          // `flat`: no frame of its own either, only the line between the
          // rail and the rows, which the table's flattened start edge no
          // longer draws.
          props.flat && "rounded-none border-y-0 border-s-0 border-e",
          props.chromeClassName,
        )}
      />
    ) : undefined;
  const showMobilePresets = hasPresets && isMobile;

  // A summary tile standing for filter values (`DataTableStatCard.filter`):
  // a click sets them and shows them on the bar, or clears them when they
  // all hold already.
  const selectCard = (card: DataTableStatCard) => {
    if (!form || !filterDefinition || !card.filter) return;
    const inputs = form.input as unknown as Record<
      string,
      { set?: (value: unknown) => void } | undefined
    >;
    const keys = Object.keys(card.filter).filter((key) =>
      filterDefinition.keys.includes(key),
    );
    if (isCardActive(card, filterValues)) {
      for (const key of keys) inputs[key]?.set?.(undefined);
      return;
    }
    for (const key of keys) inputs[key]?.set?.(card.filter[key]);
    // A key the tile clears (`undefined`) adds no chip to the bar.
    const setting = keys.filter((key) => card.filter?.[key] !== undefined);
    filterVisibility.setShown(
      [...new Set([...filterVisibility.shown, ...setting])].filter(
        (key) => filterDefinition.modes[key] !== "locked",
      ),
      true,
    );
  };

  const table = (
    <div
      ref={setRoot}
      className={cn(
        "flex flex-col gap-2",
        // Beside the rail the table and the rail are one panel: every band
        // squares its start corners against the rail's squared end ones.
        rail ? "min-h-0 min-w-0 flex-1 [&>*]:rounded-s-none" : props.className,
      )}
    >
      {props.header && (
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1">{props.header}</div>
        </div>
      )}

      {/*
          The summary opens the frame when it is there, so it takes the top
          corners `squareRight` squares, and whatever follows it (the filter
          bar, or the rows when there is none) joins under it the way the rows
          join the filter bar: flattened top, no top border, `-mt-2` against
          the wrapper's gap. The panel's own bottom border is the line
          between them.
        */}

      {showSummary && (
        <DataTableSummaryPanel
          title={
            props.summary?.title ??
            tr("dataTable.summary", { default: "Summary" })
          }
          open={summary.open}
          onOpenChange={summary.setOpen}
          cards={summary.cards}
          isActive={(card) => isCardActive(card, filterValues)}
          onSelect={form && filterDefinition ? selectCard : undefined}
          loading={summary.loading}
          content={hasSummaryContent ? summaryContent : undefined}
          className={cn(squareRight?.top, flatTop, props.chromeClassName)}
        />
      )}

      {showMobilePresets && (
        <DataTablePresetStrip
          form={form!}
          keys={filterDefinition!.keys}
          kept={filterDefinition!.kept}
          presets={presets!}
          onApply={applyPreset}
          onAll={resetFilters}
          className={cn(
            showSummary ? "-mt-2 rounded-t-none border-t-0" : squareRight?.top,
            flatTop,
            props.chromeClassName,
          )}
        />
      )}

      {showToolbar && (
        <DataTableToolbar<T>
          columns={props.columns}
          filters={untyped.filters}
          form={form}
          filterDefinition={filterDefinition}
          shownFilters={filterVisibility.shown}
          headerPopup={props.headerPopup}
          onShownFiltersChange={filterVisibility.setShown}
          canResetFilters={canResetFilters}
          leading={props.leading}
          toolbar={props.toolbar}
          sortControl={
            props.sortMenu?.items.length ? (
              <DataTableSortMenuButton
                menu={props.sortMenu}
                sort={sort}
                onSort={applySort}
              />
            ) : undefined
          }
          mobileSortControl={
            isMobileFeed && !props.sortMenu?.items.length ? (
              <DataTableMobileSortButton<T>
                columns={cols}
                sort={sort}
                onSetSort={setSortTo}
              />
            ) : undefined
          }
          actions={props.actions}
          help={hasHelp ? props.help : undefined}
          isMobile={isMobile}
          mobileFeed={isMobileFeed}
          hasCheckbox={hasCheckbox}
          selectMode={selecting}
          onSelectModeChange={(next) => {
            setSelectMode(next);
            if (!next) clearSelection();
          }}
          showColumnPicker={showColumnPicker}
          showActionsMenu={showActionsMenu}
          activeFilterCount={activeFilterCount}
          canShare={canShare}
          resetFilters={resetFilters}
          shareFilters={shareFilters}
          orderedKeys={orderedKeys}
          visibleColumns={visibleColumns}
          toggleColumn={toggleColumn}
          reorderColumn={reorderColumn}
          isRefreshing={isRefreshing}
          handleRefreshClick={handleRefreshClick}
          className={cn(
            showSummary || showMobilePresets
              ? "-mt-2 rounded-t-none border-t-0"
              : squareRight?.top,
            flatTop,
            props.chromeClassName,
          )}
        />
      )}

      {hasCheckbox && selection.size > 0 && visibleBulkActions.length > 0 && (
        <DataTableBulkBar<T>
          selection={selection}
          selectedItems={selectedItems}
          visibleBulkActions={visibleBulkActions}
          bulkCtx={bulkCtx}
          clearSelection={() => {
            clearSelection();
            setSelectMode(false);
          }}
        />
      )}

      {/*
          The toolbar, the rows and the footer are one panel: each facing edge
          is flattened and its border dropped so no double line appears, and
          `-mt-2` cancels the wrapper's `gap-2`. The footer half follows
          `showFooter`, which is true for every table that keeps its size
          picker: gating the footer on `meta` alone would pop the bar in and
          flip this bottom border on every load, since `meta` starts null and
          only fills after the fetch. Only a table that hid the picker can
          lose it, and then the rows close the panel themselves.
        */}
      <div
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scroll region must take focus for the keyboard to scroll it (WCAG 2.1.1); the lint rule does not know scroll containers
        tabIndex={0}
        className={cn(
          // `bg-card`: the rows are content between the chrome bands, and
          // keep their own surface on a muted page (a Plate's body) instead
          // of taking the chrome's colour through a transparent panel.
          "bg-card focus-visible:ring-ring/50 flex min-h-0 flex-1 flex-col overflow-auto rounded-md border outline-none focus-visible:ring-[3px] focus-visible:ring-inset",
          (showToolbar || showSummary || showMobilePresets) &&
            "-mt-2 rounded-t-none border-t-0",
          showFooter ? "rounded-b-none border-b-0" : squareRight?.bottom,
          flatRows,
          // With no toolbar and no summary the rows open the table, so
          // their top-right corner is the one `squareRight` squares.
          !showToolbar &&
            !showSummary &&
            !showMobilePresets &&
            squareRight?.top,
          // `<Table>` wraps the table in a container div whose classes it
          // hardcodes, and only this table needs that container to grow,
          // so the one class it needs is set from out here instead.
          //
          // `grow`, NOT `flex-1`: `flex-1` sets the basis to 0, and in the
          // ordinary case this wrapper has no height of its own, so a 0
          // basis with nothing to grow into collapses the table to nothing.
          // `grow` keeps the content basis and only spends space that is
          // actually free, which is the full-height case.
          "[&>[data-slot=table-container]]:grow",
        )}
      >
        {isMobileFeed ? (
          <>
            {hasCheckbox && selecting && (
              <DataTableMobileSelectBar
                allSelected={allSelected}
                someSelected={someSelected}
                disabled={selectAllDisabled}
                selectedCount={selection.size}
                totalCount={selectableCount}
                onToggleAll={toggleAll}
                onDone={() => {
                  clearSelection();
                  setSelectMode(false);
                }}
              />
            )}
            <DataTableMobileList<T>
              data={data}
              rowKeys={rowKeys}
              leaving={overlay.leaving}
              flash={overlay.flash}
              firstLoad={firstLoad}
              visibleCols={visibleCols}
              allColumns={props.columns}
              cellContext={cellContext}
              hasCheckbox={hasCheckbox}
              isRowSelectable={props.isRowSelectable}
              selecting={selecting}
              hasRowActions={hasRowActions}
              hasActiveFilters={hasActiveFilters}
              filtersAtDefault={filtersAtDefault}
              selection={selection}
              toggleRow={toggleRow}
              rowCtx={rowCtx}
              rowActions={props.rowActions}
              rowActionsDisplay={props.rowActionsDisplay}
              striped={props.striped}
              onRowClick={props.onRowClick}
              isRowActive={props.isRowActive}
              empty={props.empty}
              emptyMessage={props.emptyMessage}
              emptyState={props.emptyState}
              noMatchState={props.noMatchState}
              groupBy={props.groupBy}
              groupCounts={groupCounts}
              renderMobileRow={props.renderMobileRow}
            />
          </>
        ) : (
          /* `h-full` ONLY while the empty state is what is in the body.
                It is what lets that one row take the height the scroller grew
                into, so `align-middle` can centre the state in it.

                ⚠️ Never unconditionally. A CSS table given a height larger
                than its content does not leave the surplus at the bottom, it
                DISTRIBUTES IT ACROSS THE ROWS - so an unconditional `h-full`
                silently turns a short table into a tall one: Lore's Apps page,
                two rows in a full-height pane, rendered them 239px each. No
                unit test sees it (jsdom computes no layout) and it is invisible
                on a table long enough to fill its own container, which is why
                it reached e2e rather than review. */
          <Table
            className={cn(
              isEmptyState && "h-full",
              compact && "text-xs [&_th]:text-xs",
              // `denseHeader`: a 40 px band of uppercase labels, and a line
              // under every row. A sortable column's label is a button, which
              // the base styles reset to no text transform: it takes the
              // band's case and tracking too.
              props.denseHeader &&
                "[&_tbody_tr]:border-b [&_th]:h-10 [&_th]:text-[11.5px] [&_th]:font-semibold [&_th]:tracking-wide [&_th]:uppercase [&_th_button]:tracking-wide [&_th_button]:uppercase",
            )}
            data-dense-header={props.denseHeader || undefined}
          >
            {/* `bg-muted`, fully opaque, NOT the base header's `bg-muted/50`:
                  this header is sticky, so anything translucent lets the rows
                  scroll visibly through the column labels. Same tint, no
                  transparency.

                  Two inset lines, not one. The bottom is the divider against the
                  first row; the top is the `--bevel` highlight, which is what
                  gives the band its thickness. Inset shadows rather than borders
                  because a border on a sticky `<thead>` is dropped by the
                  collapsed table border model, and because the two lines have to
                  sit INSIDE the header's own height: it is pinned at `top-0`
                  against a scrolling body, so anything painted outside it is
                  painted over.

                  The lines sit on the cells, not on the `<thead>`: WebKit paints
                  no `box-shadow` on a table section, so on Safari the header had
                  no bottom line at all. Not `chrome` either, for the same reason,
                  and because `cn` does not know `chrome` is a background: it kept
                  `TableHeader`'s `bg-muted/50` beside it, which won. */}
            <TableHeader
              className={cn(
                // ⚠️ `[&_tr]:border-b-0` or the bottom rule is drawn TWICE: `TableHeader`
                // gives its rows a `border-b`, and the inset shadow draws the
                // same line, so the band closed with 2px where it opens with
                // 1px. The inset one wins because it is what survives the sticky
                // header being painted over.
                "bg-muted sticky top-0 z-10 [&_th]:shadow-[inset_0_1px_0_0_var(--bevel),inset_0_-1px_0_0_var(--border)] [&_tr]:border-b-0",
                props.chromeClassName,
              )}
            >
              <DataTableHeaderRow<T>
                headClassName={cellPadding.head}
                visibleCols={visibleCols}
                hasCheckbox={hasCheckbox}
                selectAllDisabled={selectAllDisabled}
                hasRowActions={hasRowActions}
                allSelected={allSelected}
                someSelected={someSelected}
                toggleAll={toggleAll}
                sort={sort}
                toggleSort={toggleSort}
                setSortTo={setSortTo}
                moveColumn={moveColumn}
                toggleColumn={toggleColumn}
                headerFilter={headerFilter}
                headerPopup={headerPopup}
              />
            </TableHeader>
            <DataTableBody<T>
              cellClassName={cellPadding.cell}
              rowMinHeight={props.rowMinHeight ?? (compact ? 0 : undefined)}
              data={data}
              cellContext={cellContext}
              rowKeys={rowKeys}
              leaving={overlay.leaving}
              flash={overlay.flash}
              firstLoad={firstLoad}
              visibleCols={visibleCols}
              hasCheckbox={hasCheckbox}
              isRowSelectable={props.isRowSelectable}
              hasRowActions={hasRowActions}
              hasActiveFilters={hasActiveFilters}
              filtersAtDefault={filtersAtDefault}
              selection={selection}
              toggleRow={toggleRow}
              rowCtx={rowCtx}
              rowActions={props.rowActions}
              rowActionsDisplay={props.rowActionsDisplay}
              striped={props.striped}
              onRowClick={props.onRowClick}
              focusedKey={keyboard.focusedKey}
              onRowFocus={keyboard.enabled ? keyboard.focusRow : undefined}
              isRowActive={props.isRowActive}
              onRowHover={props.onRowHover}
              empty={props.empty}
              emptyMessage={props.emptyMessage}
              emptyState={props.emptyState}
              noMatchState={props.noMatchState}
              groupBy={props.groupBy}
              groupCounts={groupCounts}
            />
          </Table>
        )}
      </div>

      {/* A move is otherwise silent: nothing about a reordered table is
            spoken, and the visual change is the only feedback. Outside the
            table so it is not read as a cell. */}
      <span aria-live="polite" className="sr-only">
        {orderAnnouncement}
      </span>

      {compactPager && <DataTableCompactPager meta={meta} setPage={setPage} />}

      {/* The key hints sit in the footer; a table without one lists them
            under the rows. Not on a phone, which has no keys. */}
      {keyboard.hints && !showFooter && !isMobile && (
        <DataTableKeyHints hints={keyboard.hints} className="px-1" />
      )}

      {showFooter && (
        <DataTableFooter
          pageSizes={props.pageSizes}
          sizeForm={sizeForm}
          meta={meta}
          isMobile={isMobile}
          setPage={setPage}
          hints={
            keyboard.hints && !isMobile ? (
              <DataTableKeyHints hints={keyboard.hints} />
            ) : undefined
          }
          className={cn(squareRight?.bottom, flatBottom, props.chromeClassName)}
        />
      )}
    </div>
  );

  return (
    <ClientOnly>
      {rail ? (
        <div className={cn("flex min-h-0", props.className)}>
          {rail}
          {table}
        </div>
      ) : (
        table
      )}
    </ClientOnly>
  );
};

/**
 * Whether every filter value a summary tile stands for holds now. Compared
 * as JSON, so an array value matches the same members in the same order; an
 * `undefined` value (the tile clears that filter) holds while the field is
 * empty: unset, `""` or an emptied multi-select.
 */
const isCardActive = (
  card: DataTableStatCard,
  values: Record<string, unknown>,
): boolean => {
  if (!card.filter) return false;
  const entries = Object.entries(card.filter);
  const empty = (value: unknown) =>
    value === undefined ||
    value === null ||
    value === "" ||
    (Array.isArray(value) && value.length === 0);
  return (
    entries.length > 0 &&
    entries.every(([key, value]) =>
      value === undefined
        ? empty(values[key])
        : JSON.stringify(values[key]) === JSON.stringify(value),
    )
  );
};
