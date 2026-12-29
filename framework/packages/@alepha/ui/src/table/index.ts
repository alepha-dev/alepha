/**
 * Data tables.
 *
 * `DataTable` is a table wired for server-side pagination, sorting and
 * filtering, with row and bulk actions, persisted filters and a static mode for
 * local data (`paginateLocal`). Its filters are a record of fields
 * (`DataTableFilterFields`) that it draws on its own filter bar, and a field
 * naming a `column` also behind a funnel in that column's header. With a
 * `persistenceKey`, the reader keeps a set of filters under a name and loads it
 * back from the bar's Filter menu. Above that
 * bar it can hold a collapsible summary (`DataTableSummary`): stat cards
 * (`DataTableStatCard`) given or fetched with the table's filters, and any
 * node beside them. A `help` node sits behind a `?` at the end of the
 * toolbar's icons. A page with views of one table is a `PlateLayout`, whose
 * folder tabs sit above it.
 * `DataTableFilterBar` is that filter bar alone, over a form of your own, for a
 * page of charts filtered as a table is.
 * `DataTableFilterMenu`, `DataTableFilterDialog` and `DataTableBulkMenu`
 * are its parts, and `useTableSelection` its selection state.
 * `readPersisted` and `writePersisted` are where a table keeps what it
 * remembers under its `persistenceKey`, for a page control beside the table
 * (a grouping, a view) to be remembered the same way; they go to
 * `localStorage` unless a `DataTablePersistenceStorage` is passed, which is
 * what a table's `persistenceStorage` prop takes to keep its state elsewhere,
 * such as the user's preferences on a server. `PermissionMatrix` is the grid of
 * roles against permissions the admin and account kits draw.
 *
 * @module alepha.ui.table
 */

export { PAGE_SIZES } from "./DataTableFooter.tsx";
export { DATA_TABLE_PRIORITY_WIDTHS } from "./dataTablePriority.ts";
export { DataTable, type DataTableProps } from "./DataTable.tsx";
export type { DataTableBaseProps } from "./dataTableBaseProps.ts";
export type {
  DataTableEmptyState,
  DataTableFilterField,
  DataTableFilterFieldOptions,
  DataTableFilterFields,
  DataTableFilterMode,
  DataTableFilterPreset,
  DataTableFilters,
  DataTableFilterValues,
  DataTableNoFilterFields,
  DataTablePersistedFacets,
  DataTablePreset,
  DataTablePresets,
  DataTableSource,
  DataTableGroupBy,
  SortState,
  DataTableKeyBinding,
  DataTableKeyboard,
  DataTableMobileColumnRole,
  DataTableMobileLayout,
  DataTableMobileRowContext,
  DataTableNamedSort,
  DataTableSortMenu,
  DataTableStatCard,
  DataTableSummary,
  DataTableSummaryContext,
  DataTableSummaryFetcher,
  BulkAction,
  BulkActionContext,
  BulkMenuAction,
  ColumnDef,
  DataTableCellContext,
  RowAction,
  RowActionContext,
  RowActionEntry,
  RowActionGroup,
  TableAction,
  TableFetcher,
} from "./dataTableTypes.ts";
export {
  DataTableBulkMenu,
  type DataTableBulkMenuProps,
} from "./DataTableBulkMenu.tsx";
export { dataTableFilterKeys } from "./dataTableFilterFields.ts";
export {
  DATA_TABLE_PERSISTED_SUFFIXES,
  type DataTablePersistenceStorage,
  localStorageDataTableStorage,
  readPersisted,
  writePersisted,
} from "./dataTablePersistence.ts";
export {
  DATA_TABLE_FILTERS_QUERY_KEY,
  DATA_TABLE_NO_STORED_FILTERS,
} from "./dataTableQueryKeys.ts";
export {
  DataTableFilterBar,
  type DataTableFilterBarField,
  type DataTableFilterBarProps,
} from "./DataTableFilterBar.tsx";
export {
  DataTableFilterDialog,
  type DataTableFilterDialogProps,
} from "./DataTableFilterDialog.tsx";
export {
  DataTableFilterMenu,
  type DataTableFilterMenuProps,
} from "./DataTableFilterMenu.tsx";
export type {
  DataTableFilterOperatorOption,
  DataTableFilterOperatorPreset,
  DataTableFilterOperatorValue,
} from "./DataTableFilterOperator.tsx";
export type { DataTableCellPadding } from "./dataTableCellPadding.ts";
export type { DataTableSquareRight } from "./dataTableSquareRight.ts";
export {
  type LocalPage,
  paginateLocal,
  type PaginateLocalOptions,
} from "./paginateLocal.ts";
export {
  PermissionMatrix,
  type PermissionMatrixColumn,
  type PermissionMatrixGroup,
  type PermissionMatrixProps,
  type PermissionMatrixRow,
} from "./PermissionMatrix.tsx";
export { type TableSelection, useTableSelection } from "./useTableSelection.ts";
