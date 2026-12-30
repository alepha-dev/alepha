import type { ReactNode } from "react";

import type { DataTableCellPadding } from "./dataTableCellPadding.ts";
import type { DataTablePersistenceStorage } from "./dataTablePersistence.ts";
import type { DataTableSquareRight } from "./dataTableSquareRight.ts";
import type {
  DataTableEmptyState,
  DataTableFilterFields,
  DataTableFilters,
  DataTableNoFilterFields,
  DataTablePersistedFacets,
  DataTableGroupBy,
  DataTableKeyboard,
  DataTableMobileLayout,
  DataTableMobileRowContext,
  DataTableSortMenu,
  DataTableSummary,
  BulkAction,
  BulkMenuAction,
  ColumnDef,
  RowActionEntry,
  SortState,
  TableAction,
} from "./dataTableTypes.ts";

/**
 * ⚠️ **A page-level action goes INSIDE the table, not above it.**
 *
 * DataTable owns a toolbar, and that toolbar is the page's action bar. A
 * "New" button, a picker, an import, an export all belong in it. Putting one
 * in a `CardHeader` above the table produces two stacked bars saying one
 * thing - which is exactly what the epic page's Quests tab looked like until
 * feedback #2006, a hand-rolled header holding a title and an "Attach Quest"
 * button, sitting directly on top of a toolbar holding the column picker and
 * refresh.
 *
 * The rule is written here rather than only on the props because this is
 * where a reader - human or agent - looks first, and the drift comes from
 * not knowing the slot exists rather than from choosing against it.
 *
 * Three slots, and which one is a question about the control, not the action:
 *
 * - `actions` - a button that does something on click. Rendered in the
 *   right-hand icon group beside the column picker: a ghost icon with a
 *   tooltip from its own `label`, or, with `primary: true`, a solid button
 *   showing the label. The page's create action is a ghost `Plus`, like the
 *   icons beside it; `primary` is for a main action that creates nothing in
 *   the list, such as a deploy or an upload.
 * - `toolbar` - anything else: a labelled button, a popover trigger, a
 *   segmented control, a group of them. Rendered to the right of the filter
 *   inputs and vertically centred, so it does not have to match their height.
 * - `bulkActions` - operates on the checkbox selection, and only appears
 *   while something is selected. A button, or a menu of them resolved on
 *   demand (`BulkMenuAction`, for "add to release" and its kind).
 *
 * ```tsx
 * <DataTable<Quest>
 *   data={quests}
 *   columns={columns}
 *   // A popover trigger: `toolbar`, because it is not an icon button.
 *   toolbar={<QuestPicker onAttach={attach} />}
 *   // Buttons that act on click: `actions`. The create control is a bare `Plus`.
 *   actions={[
 *     { icon: Plus, label: "New quest", onClick: create },
 *     { icon: Download, label: "Export", onClick: exportAll },
 *   ]}
 * />
 * ```
 *
 * The exception is a control that LEAVES the page - a back link, a tab bar,
 * breadcrumbs. Those are navigation, not actions on this table, and belong
 * where the page's other navigation is.
 *
 * The same goes for what a page SAYS about its list. Totals go in `summary`,
 * the collapsible band of stat cards at the top of the table, and an
 * explanation goes in `help`, the `?` at the end of the icon group: not a row
 * of tiles and an alert stacked above the table, outside its frame, where they
 * cannot follow its filters and cannot be put away.
 */

export interface DataTableBaseProps<
  T,
  F extends DataTableFilterFields = DataTableNoFilterFields,
> {
  /**
   * Column definitions, keyed by the property name they read from.
   */
  columns: Record<string, ColumnDef<T>>;
  /**
   * Per-row action menu builder. Return an array of `RowAction` per
   * item. Each `onClick` receives `(item, { refresh, clearSelection })`.
   *
   * An entry may also be a {@link RowActionGroup}: a label, an icon and
   * the actions it holds, rendered as a submenu; a group inside a group is a
   * submenu inside it.
   */
  rowActions?: (item: T) => RowActionEntry<T>[];
  /**
   * Actions applied to selected rows (enables checkbox column). A
   * {@link BulkAction} is a button whose `onClick` receives
   * `(items, { refresh, clearSelection })`; a {@link BulkMenuAction} is a
   * button that opens a menu of such actions, produced on demand.
   */
  bulkActions?: Array<BulkAction<T> | BulkMenuAction<T>>;
  /**
   * Whether a given row may be selected when {@link bulkActions} is set.
   * Absent means every row is selectable.
   *
   * A row for which this returns `false` renders a disabled checkbox, cannot
   * be toggled by click or keyboard, and is skipped by select-all.
   */
  isRowSelectable?: (item: T) => boolean;
  /**
   * Page size the table opens on. The reader can change it from the footer;
   * with `persistenceKey` set, their choice is remembered and wins over this.
   */
  defaultSize?: number;
  /**
   * Sizes offered in the footer picker. Defaults to {@link PAGE_SIZES}.
   *
   * Pass `[]` to hide the picker entirely, for a table whose page size is
   * not the reader's business. The size is then {@link defaultSize}, always:
   * a size the reader stored before the picker went is not restored.
   */
  pageSizes?: number[];
  /**
   * `false` shows every row on one page, with no footer: no size picker and
   * no pager. For a short list a reader wants whole, such as an app's
   * environment variables, where "page 1 of 1" is noise and a twenty-first
   * row on a second page is a row nobody finds.
   *
   * ⚠️ Static `data` only. A `fetch` table is paged by the server, so it
   * keeps its footer whatever this says: hiding it would hide rows.
   *
   * `"compact"` replaces the footer with a small pager under the rows:
   * "Page 2 of 5" and two chevrons, no size picker, no numbered pages, no
   * band, and nothing at all while the rows fit on one page. Static rows and
   * a `fetch` table alike, so it is the setting for a server-paginated list
   * laid inside something small, a settings dialog above all.
   *
   * @default true
   */
  pagination?: boolean | "compact";
  /**
   * Called with the page on screen (zero-based) and the number of pages,
   * on mount and whenever either changes.
   *
   * For static `data` the caller loads in batches (a cursor-paged list):
   * when the reader reaches the last page and the server holds more, fetch
   * the next batch and append it, so the footer's pager stays the one
   * paging control and no "Load more" button sits under it.
   *
   * ```tsx
   * <DataTable
   *   data={rows}
   *   onPage={({ page, totalPages }) => {
   *     if (hasMore && page >= totalPages - 1) void loadMore();
   *   }}
   * />
   * ```
   */
  onPage?: (state: { page: number; totalPages: number }) => void;
  /**
   * Hide the toolbar band entirely: no search, no filter bar, no column
   * picker, no actions menu, no `actions`, `toolbar`,
   * `leading`, `afterFilters` or `help`.
   *
   * For a table inside a dialog or a settings section, where the section's
   * own heading already names the list and the band is chrome over five
   * rows. Whatever the caller still needs (a "New" button) goes in the
   * surrounding section instead.
   *
   * @default false
   */
  hideToolbar?: boolean;
  /**
   * How tight the rows sit: `"normal"`, or `"compact"`, which defaults the
   * cell padding to `small` and sets the header and rows in a smaller type.
   * An explicit {@link cellPadding} still wins over the padding half.
   *
   * With `hideToolbar` and `pagination="compact"`, it is what makes a table
   * light enough for a dialog.
   *
   * @default "normal"
   */
  density?: "normal" | "compact";
  /**
   * Rows of 24 pixels under a header of 28, in the smaller type of
   * `density="compact"`: for a long list read whole, such as a repository's
   * dependencies, usually with `pagination={false}`. A button inside a cell,
   * the row menu's included, is made to fit; anything taller still grows its
   * row.
   *
   * It wins over {@link density}. An explicit {@link cellPadding} or
   * {@link rowMinHeight} still wins over it.
   *
   * @default false
   */
  thin?: boolean;
  /**
   * Shade every other row, for a wide table whose rows are hard to follow
   * across.
   *
   * @default false
   */
  striped?: boolean;
  /**
   * How `rowActions` render: `"menu"`, a three-dots menu at the end of the
   * row, or `"inline"`, one outlined icon button per action, named by a
   * tooltip and red when `destructive`.
   *
   * Inline suits a row with two or three actions the reader uses often
   * (edit, remove); past that the row turns into a toolbar. A group still
   * opens a menu, after the buttons.
   *
   * @default "menu"
   */
  rowActionsDisplay?: "menu" | "inline";
  /**
   * Stable row identifier. Defaults to `item.id`.
   *
   * Rows with neither fall back to their position in the current page, which
   * is stable across renders but NOT across sorting or paging - the same row
   * sorted into a different slot becomes a different row as far as React and
   * the selection are concerned. Pass this whenever rows can be selected or
   * hold an inline input and the data has no `id`.
   */
  rowKey?: (item: T) => string;
  /**
   * Click handler invoked when a row is clicked (excluding action
   * buttons).
   */
  onRowClick?: (item: T) => void;
  /**
   * The row the page has open somewhere else, a detail pane most often:
   * drawn highlighted and marked `aria-current`, so the reader sees which
   * row the pane shows. Read every render.
   */
  isRowActive?: (item: T) => boolean;
  /**
   * Pointer handler invoked with the row under the pointer, and with
   * `undefined` when the pointer leaves the body.
   *
   * For a surface BESIDE the table that narrows to the row being pointed at.
   * It is not a selection and it must not drive one - the pointer leaves on
   * its own, and anything that survives that should be a click.
   *
   * ⚠️ Pointer only, so whatever it drives has to be reachable another way:
   * a keyboard reader never fires it, and neither does a touch reader.
   */
  onRowHover?: (item: T | undefined) => void;
  /**
   * Auto-refresh interval in ms (only when document is visible).
   *
   * Meaningless in static-data mode: there is no request to repeat, and a
   * changed `data` array is already on screen the render it changes.
   */
  pollMs?: number;
  /**
   * Reload when the reader comes back to the tab (#Q4069): on
   * `visibilitychange` to visible, the signal `useQuery`'s `refetchOnFocus`
   * reads. Off by default, as there.
   *
   * A background reload: the rows stay on screen and the page, sort,
   * filters and selection are kept. Skipped when the rows were read in the
   * last 10 seconds, while rows are selected, and while a field inside the
   * table has focus. Prefer it to `pollMs` for a list that only moves while
   * the reader is away: it sends nothing while nobody looks.
   *
   * Meaningless in static-data mode, like `pollMs`.
   */
  refreshOnFocus?: boolean;
  /**
   * External refetch trigger. Bump this value (e.g. from a `useState`
   * counter) after a mutation performed *outside* the table (such as a
   * toolbar upload action) to make the table reload. Row/bulk actions
   * already get `ctx.refresh()`; this is the escape hatch for everything
   * else. Changing it resets to page 0 and refetches; the initial value
   * is ignored (the table fetches on mount regardless).
   *
   * Not needed in static-data mode: a new `data` array is picked up on its
   * own. Bumping this there only resets to page 0.
   */
  refreshSignal?: number | string;
  /**
   * The table's filters, as a record of fields. DataTable owns the form,
   * draws the fields on its filter bar in the toolbar (behind a dialog on a
   * phone), and refetches as they change. See {@link DataTableFilters} for
   * the call-site form, the modes and what is remembered.
   */
  filters?: DataTableFilters<F>;
  /**
   * When set, filter values, the filters on the bar, column visibility, and
   * sort state are persisted under this key, to `localStorage` unless
   * {@link persistenceStorage} names another store, and the filter menu
   * offers to save the current filters under a name. Pick a key that's
   * unique per page and per scope (e.g. `"admin.users"`,
   * `\`lor.board.${campaignId}\``).
   *
   * Narrow what it stores with {@link persist}.
   */
  persistenceKey?: string;
  /**
   * Where {@link persistenceKey} is stored: `localStorage` when absent. Pass
   * a {@link DataTablePersistenceStorage} to keep the table's state somewhere
   * else, for instance in the user's preferences on the server so it follows
   * them to another device.
   *
   * The storage answers synchronously, so a remote one is loaded before the
   * table mounts. Keep its identity for the table's lifetime: it is read on
   * mount and when the key changes.
   */
  persistenceStorage?: DataTablePersistenceStorage;
  /**
   * Which facets {@link persistenceKey} stores. All three by default, so this
   * is only ever worth passing to turn one OFF.
   *
   * The case it exists for: a list whose column layout is worth remembering
   * and whose filters are not. Lore's Apps page had to give up persistence
   * entirely to avoid opening narrowed by last week's search, because the
   * three were one switch.
   *
   * Ignored without a `persistenceKey`, which stores nothing either way.
   */
  persist?: DataTablePersistedFacets;
  /**
   * Hide the built-in column visibility dropdown in the toolbar.
   */
  hideColumnPicker?: boolean;
  /**
   * Hide the built-in actions menu (Refresh, Clear filters).
   */
  hideActionsMenu?: boolean;
  /**
   * Extra slot rendered to the right of the filter inputs in the
   * toolbar, typically a "New" / "Create" button, or any page-level action
   * that is not a bare icon button (see the note on `DataTableProps`: it
   * belongs here rather than in a header above the table).
   *
   * Vertically centred in the bar (`self-center`) regardless of its own
   * height, so it no longer has to match the filter inputs. It used to inherit
   * the bar's `items-end`, which meant anything shorter than h-9 hung off the
   * bottom edge and a labelled filter dragged the button down with it.
   */
  toolbar?: ReactNode;
  /**
   * Free-form content drawn right after the filters, against the last one,
   * while `toolbar` sits at the far end of the row: a switch between the views
   * of the list ("Upcoming / Past"), which narrows the rows as the search
   * beside it does.
   *
   * On a phone, where the filters collapse into a dialog, it stays on the
   * row.
   */
  afterFilters?: ReactNode;
  /**
   * Standalone actions rendered in the toolbar's right-hand icon group,
   * before the column picker and separated from the filter area by a
   * divider. The table renders the button itself, so callers only supply
   * the icon/label/handler: a ghost icon with a tooltip by default, or a
   * solid labelled button when the action is marked `primary`.
   */
  actions?: TableAction[];
  /**
   * The collapsible summary panel at the top of the table, above the filter
   * bar: a grid of stat cards, given or fetched with the table's filters, and
   * any node under them. See {@link DataTableSummary}.
   *
   * Open by default. The reader's open or closed choice is stored under
   * {@link persistenceKey}, like the page size.
   *
   * ```tsx
   * <DataTable<Order, typeof filterFields>
   *   fetch={fetchOrders}
   *   filters={{ fields: filterFields }}
   *   summary={{
   *     // Called with the filters the rows answer, on every reload of the
   *     // set: the totals describe the filtered list, not the page.
   *     fetch: async ({ filters, signal }) => {
   *       const stats = await client.getOrderStats(
   *         { query: { status: filters?.status } },
   *         { request: { signal } },
   *       );
   *       return [
   *         { label: "Orders", value: l(stats.count), icon: ShoppingCart },
   *         { label: "Revenue", value: money(stats.totalCents) },
   *         {
   *           label: "Refunded",
   *           value: l(stats.refunded),
   *           hint: money(stats.refundedCents),
   *           tone: stats.refunded > 0 ? "warning" : undefined,
   *         },
   *       ];
   *     },
   *     // Anything that is not a figure, under the cards.
   *     content: <OrdersChart />,
   *   }}
   *   columns={columns}
   * />
   * ```
   *
   * Static figures go in `cards` instead of `fetch`; a node alone goes in
   * `content`. With nothing to show (no card and no content) the panel is not
   * drawn at all.
   */
  summary?: DataTableSummary<F>;
  /**
   * Draws the rows in groups that fold, each under a header with its label
   * and count. See {@link DataTableGroupBy}.
   */
  groupBy?: DataTableGroupBy<T>;
  /**
   * The page's explanation, behind a `?` icon at the end of the toolbar's icon
   * group, after refresh. It opens a hover card on hover, on keyboard focus
   * and on a click or a tap, and the card stays open while the pointer moves
   * into it, so a link inside it can be followed.
   *
   * For what a reader needs once and then not again: how the list is built,
   * why a row cannot be edited, what a status means.
   *
   * ```tsx
   * <DataTable<Sale>
   *   fetch={fetchSales}
   *   help={
   *     <>
   *       <p className="font-medium">A locked journal</p>
   *       <p className="text-muted-foreground">
   *         Every payment is written once. A mistake is corrected by a
   *         reversing entry, and each entry is fingerprinted.
   *       </p>
   *     </>
   *   }
   *   columns={columns}
   * />
   * ```
   */
  help?: ReactNode;
  /**
   * Extra classes applied to the outer wrapper.
   */
  className?: string;
  /**
   * Extra classes applied to the table's chrome bands: the summary panel and
   * the filter bar above, the sticky column header and the pagination footer
   * below.
   *
   * Merged after their own classes, so a background here replaces the
   * background of their default `chrome` surface (the bevel line stays):
   * `chromeClassName="bg-transparent"` lets the surface the table sits on
   * show through.
   *
   * ⚠️ The column header is sticky, and a translucent one lets the rows
   * scroll visibly through its labels. Prefer an opaque background on a
   * table long enough to scroll.
   */
  chromeClassName?: string;
  /**
   * Square the table's right corners, for a table that another panel joins
   * on its right so the two read as one block: the panel carries the
   * rounded corners, and the table's right border is the line between them.
   * "Right" is the end side: on a right-to-left page the panel and the
   * squared corners are on the left.
   *
   * `true` squares them always. A breakpoint (`"lg"`) squares them from that
   * width up only, for a panel that is itself hidden below it: the table on
   * its own keeps its rounded corners.
   */
  squareRight?: DataTableSquareRight;
  /**
   * Drop the table's own outer frame: no rounded corners, and no border on
   * the left, right, top or bottom of the toolbar, the rows or the footer.
   * The lines BETWEEN them stay, since those separate the table's own bands.
   * The presets rail loses its frame too, keeping only its line against the
   * rows.
   *
   * For a table laid flush inside a frame something else draws - a page
   * whose gutters are its rules, a pane with its own border - where the
   * table's own edge would be a second line one pixel from the first.
   *
   * @default false
   */
  flat?: boolean;
  /**
   * The header popup, an opt-in header: each column whose filter names it in
   * `column` shows its name and a small chevron, and nothing else (no sort
   * glyph, no funnel). The name and the chevron are one button opening a
   * popup that holds, top to bottom, the sort entries for a sortable column
   * (the order in force ticked, choosing it again removes the sort), the
   * column's filter drawn in place, and a « Reset » that empties that filter
   * and leaves the sort. A sortable column with no filter opens the sort
   * entries alone, without a chevron. A click on the name no longer sorts.
   *
   * The chevron takes the accent colour while its filter holds a value, and
   * that is the only sign of it: a column filter is never drawn on the bar,
   * in its « + » menu or in the phone dialog. Two fields naming one column
   * with `range: "min"` and `range: "max"` draw one open « Min » / « Max »
   * pair.
   *
   * @default false
   */
  headerPopup?: boolean;
  /**
   * How much room the cells give their content: `small`, `normal` (the
   * default, the `Table` primitives' own padding) or `large`. Applies to the
   * header, the rows and the loading skeleton alike. A column's own
   * `className` still wins over it.
   */
  cellPadding?: DataTableCellPadding;
  /**
   * Minimum height for body data rows and loading skeleton rows, so rows
   * with and without action buttons keep a consistent height while taller
   * content still grows naturally. Pass a pixel number (e.g. `48`), any CSS
   * length (e.g. `"3rem"`), or `0` to disable the floor. `density="compact"`
   * disables the default floor unless `rowMinHeight` is explicitly set, and
   * {@link thin} lowers it to 24.
   *
   * @default 42
   */
  rowMinHeight?: number | string;
  /**
   * Title of the empty state shown when NO filter is set, replacing its
   * default "No items".
   *
   * Kept as the one-line escape hatch it has always been, so it also
   * suppresses the default description: a caller who wrote the whole message
   * in here does not want "Nothing here yet." underneath it. A filtered page
   * that came back empty never shows it, since "No epics yet." is false
   * there: it shows {@link noMatchState}, or its defaults. For a title AND a
   * description, use {@link emptyState}.
   */
  emptyMessage?: string;
  /**
   * The empty state shown when the page came back empty and NO filter is set.
   * Defaults to an inbox icon, "No items" and "Nothing here yet.".
   */
  emptyState?: DataTableEmptyState;
  /**
   * The empty state shown when the page came back empty and at least one
   * filter IS set. Defaults to a struck-through search icon, "No match" and
   * "Try adjusting or clearing the filters.".
   *
   * Only reachable when `filters` is set: with no filter form there is
   * nothing to be filtered by, so an empty page can only mean {@link
   * emptyState}.
   */
  noMatchState?: DataTableEmptyState;
  /**
   * Rich empty-state node rendered when the page is empty, e.g. an icon +
   * message + optional call-to-action. Replaces the whole thing, both states
   * included, so it outranks every prop above.
   *
   * ⚠️ **Only for a table with no {@link filters}.** Replacing both states
   * with one node makes the table structurally incapable of telling them
   * apart, whatever the node says: a filter that matched nothing renders the
   * "there is nothing here" message, with the filter that produced it still
   * sitting in the toolbar above. Lore's Apps page shipped exactly that and
   * offered to create the first app to a reader who had just searched for
   * one (feedback #P2160); its Releases page had the same defect, unreported
   * only because nobody had filtered it to zero.
   *
   * With `filters` set, reach for {@link emptyState} and {@link noMatchState}
   * instead. They take the same three pieces - `icon`, `title`,
   * `description` - plus an `action` slot for the button, and the table keeps
   * the choice between the two, which is the part a caller cannot get right
   * from the outside.
   *
   * Not type-enforced: the combination is a live one downstream, so the rule
   * is stated here rather than made uncompilable.
   */
  empty?: ReactNode;
  /**
   * Free-form content rendered above the toolbar (e.g. a page title).
   *
   * `header` is for a page title above the table; `leading` is for a section
   * title on the toolbar's own row.
   */
  header?: ReactNode;
  /**
   * Free-form content drawn at the start of the toolbar's row, before the
   * search, and vertically centred like `toolbar`: a section's title, say
   * its icon, name and count, when one page holds several tables and each
   * should read as one line of title and controls.
   *
   * On a phone, where the filters collapse into a dialog, it stays on the
   * row, before the button that opens that dialog. The table draws nothing
   * of its own here: what goes in is the caller's.
   *
   * Use `header` for a page title above the toolbar, `leading` for a section
   * title on it.
   */
  leading?: ReactNode;
  /**
   * Initial sort state. When `persistenceKey` is set, a persisted sort
   * takes precedence over this.
   */
  defaultSort?: SortState | null;
  /**
   * Called whenever the user toggles a column header. Receives the new
   * sort state (`null` when sort is cleared). Use this if you need a
   * persistence layer beyond `persistenceKey` (e.g. URL state).
   */
  onSortChange?: (sort: SortState | null) => void;
  /**
   * A "Sort: Newest" button in the toolbar, opening the named orders the
   * page offers, with an optional sentence explaining them at the foot of
   * the menu. See {@link DataTableSortMenu}.
   *
   * A pick is the table's sort like a header click: stored under
   * {@link persistenceKey}, reported to {@link onSortChange}, shown by the
   * header's arrow when it sorts by a column.
   *
   * ```tsx
   * <DataTable<Alarm>
   *   fetch={fetchAlarms}
   *   defaultSort={{ field: "raisedAt", direction: "desc" }}
   *   sortMenu={{
   *     items: [
   *       { label: "Newest", sort: { field: "raisedAt", direction: "desc" } },
   *       { label: "Most urgent", sort: { field: "severity", direction: "desc" } },
   *     ],
   *     footer: "Most urgent puts critical alarms first.",
   *   }}
   *   columns={columns}
   * />
   * ```
   */
  sortMenu?: DataTableSortMenu;
  /**
   * Keyboard row focus, off by default. While the table is mounted, J and
   * the down arrow move a focused row down, K and the up arrow move it up,
   * Enter opens it (calls {@link onRowClick}, or follows the first link in
   * the row) and X ticks its checkbox when the table has `bulkActions`.
   * The focused row is marked and scrolled into view, and a click on a row
   * focuses it too.
   *
   * Keys are ignored while the reader types in an input, a textarea, a
   * select or a contenteditable, inside an open menu or dialog, and with
   * Ctrl, Alt, Meta or Shift held. The footer lists the keys, the page's
   * own included.
   *
   * `true` turns it on; an object adds the page's hooks: the focused row
   * reported as it moves (`onFocusChange`), and keys of its own acting on
   * it (`keys`). See {@link DataTableKeyboard}.
   *
   * ```tsx
   * <DataTable<Ticket>
   *   data={tickets}
   *   columns={columns}
   *   onRowClick={open}
   *   keyboard={{
   *     onFocusChange: setPreviewed,
   *     keys: [{ key: "a", label: "Assign to me", onKey: assignToMe }],
   *   }}
   * />
   * ```
   *
   * ⚠️ The keys listen on the document, so one table per page should have
   * it on.
   */
  keyboard?: boolean | DataTableKeyboard<T>;
  /**
   * The container width, in pixels, under which the columns of each
   * {@link ColumnDef.priority} hide. Replaces the default,
   * `{ 2: 480, 3: 640, 4: 768, 5: 960 }`, whole: a priority missing from the
   * record never hides.
   *
   * Measured on the table's own container, so a table in a narrow pane
   * sheds columns on a wide screen too.
   */
  priorityWidths?: Record<number, number>;
  /**
   * A denser column header band: 40 px high, labels in uppercase at 11.5 px
   * and weight 600, and a line under every row. For long operational lists
   * read by scanning.
   *
   * @default false
   */
  denseHeader?: boolean;
  /**
   * How the table renders on phones (below `md`, `useIsMobile()`):
   *
   * - `"auto"` (default): renders a Semantic Feed List with full-width wrapping
   *   titles, inline badges/metadata, labeled details for remaining columns,
   *   always-reachable row actions, a scrollable preset strip, and a mobile
   *   sort picker.
   * - `"list"`: explicit alias for the Semantic Feed List on phones.
   * - `"table"`: keeps the traditional horizontal-scroll `<table>` on phones,
   *   for grids and matrices where column alignment is essential.
   *
   * @default "auto"
   */
  mobileLayout?: DataTableMobileLayout;
  /**
   * Optional custom renderer for each item in the mobile Semantic Feed List,
   * while `DataTable` keeps owning toolbar, presets, selection, bulk actions,
   * grouping, optimistic motion, empty states, skeletons and pagination.
   */
  renderMobileRow?: (item: T, context: DataTableMobileRowContext) => ReactNode;
  /**
   * When true (default when `filters` is set), the table refetches on
   * every `form:changed` event, debounced by 250ms. Set to `false` to
   * require an explicit submit.
   */
  autoApplyFilters?: boolean;
}
