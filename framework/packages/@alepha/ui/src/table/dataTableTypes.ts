import type {
  Infer,
  Page,
  ZObject,
  ZodOptional,
  ZodString,
  ZType,
} from "alepha";
import type { FormModel } from "alepha/react/form";
import type { ComponentType, ReactNode, SVGProps } from "react";

import type { BadgeTone } from "../core/Badge.tsx";
import type { ControlProps } from "../form/Control.tsx";
import type { SelectOption } from "../form/ControlSelect.tsx";
import type {
  DataTableFilterOperatorOption,
  DataTableFilterOperatorPreset,
  DataTableFilterOperatorValue,
} from "./DataTableFilterOperator.tsx";
import type { OptimisticRows } from "./useOptimisticRows.ts";

type IconType = ComponentType<SVGProps<SVGSVGElement>>;

/**
 * What a cell may know about its table beyond its own row: the second
 * argument of every {@link ColumnDef.cell}.
 */
export interface DataTableCellContext {
  /**
   * The search the rows on screen answer: the value of the table's search
   * filter (the field with `preset: "search"`), trimmed, or `undefined` when
   * there is none or it is empty. Hand it to `<Highlight>`:
   *
   * ```tsx
   * cell: (row, ctx) => <Highlight text={row.name} query={ctx?.search} />
   * ```
   *
   * It is the search the CURRENT rows were fetched with, not the one being
   * typed: in fetch mode it changes when the next page lands, so the marks
   * never run ahead of the rows they sit in.
   */
  search?: string;
}

export type DataTableMobileColumnRole =
  | "title"
  | "badge"
  | "body"
  | "meta"
  | "detail"
  | "hidden";

export type DataTableMobileLayout = "auto" | "list" | "table";

/**
 * What a custom mobile row renderer ({@link DataTableBaseProps.renderMobileRow})
 * receives beside its row.
 */
export interface DataTableMobileRowContext {
  /**
   * Whether this row is currently selected for bulk actions.
   */
  selected: boolean;
  /**
   * Toggles this row's selection state.
   */
  toggleSelect: () => void;
  /**
   * Whether the table is currently in mobile selection mode.
   */
  selecting: boolean;
  /**
   * Context passed to every column's `cell(item, context)` (e.g. active search).
   */
  cellContext: DataTableCellContext;
  /**
   * Pre-rendered row actions (menu or inline buttons), or `null` when none.
   */
  actions: ReactNode;
  /**
   * Renders a declared column's cell for this row, or `null` if unknown.
   */
  renderCell: (key: string) => ReactNode;
}

export interface ColumnDef<T> {
  label: string;
  /**
   * A sentence explaining what the column holds, shown as the header's
   * tooltip, for a column whose label alone would be misread: a count that
   * only counts what is kept, a date in a zone that is not the reader's.
   */
  hint?: string;
  /**
   * Draws the column's cell for one row. The second argument says what the
   * table knows beyond the row, such as the search the rows answer, for a
   * cell that marks it with `<Highlight>`. See {@link DataTableCellContext}.
   *
   * Optional so a test, an export or any caller drawing a cell by hand can
   * still call `cell(row)`; the table itself always passes it.
   */
  cell: (item: T, context?: DataTableCellContext) => ReactNode;
  sortable?: boolean;
  /**
   * Sort key sent to the API. Defaults to the column key.
   */
  sortKey?: string;
  /**
   * Static-data mode only: the value this column sorts on, for a column
   * whose sort key is not a plain property of the row (a derived total, a
   * joined label). Defaults to `item[sortKey]`.
   *
   * Ignored when the table fetches: there the server owns the ordering.
   */
  sortValue?: (item: T) => unknown;
  /**
   * When true, the column starts hidden. The user can still toggle it
   * on via the built-in column picker. Pass `hideColumnPicker` on the
   * table to forbid toggling entirely.
   */
  defaultHidden?: boolean;
  /**
   * How long the column holds on as the table narrows. `1` is kept longest;
   * a larger number hides sooner. A column without one never hides.
   *
   * The table measures its own container, not the viewport, and hides each
   * column whose priority has a width in the table's `priorityWidths` larger
   * than that container. By default priority `5` hides under 960 px, `4`
   * under 768 px, `3` under 640 px and `2` under 480 px; `1` never hides.
   *
   * Hidden this way, the column is still ticked in the column picker: the
   * reader's choice is left as it is, and the column comes back as soon as
   * the table is wide enough again.
   *
   * ```tsx
   * const columns = {
   *   title: { label: "Title", cell: (r) => r.title },
   *   owner: { label: "Owner", priority: 2, cell: (r) => r.owner },
   *   updated: { label: "Updated", priority: 3, cell: (r) => r.updated },
   * };
   * ```
   */
  priority?: number;
  /**
   * Where this column sits in the mobile Semantic Feed List (below `md`,
   * when `mobileLayout` is `"auto"` or `"list"`).
   *
   * - `"title"`: Main heading at the top of the item, wrapping naturally.
   * - `"badge"`: Inline pill or chip drawn without its column label.
   * - `"body"`: Full-width block under the title (progress bar, preview).
   * - `"meta"`: Compact inline metadata in the footer row (timestamps, counts).
   * - `"detail"`: Labeled key-value entry in the item's details grid, skipped
   *   when the cell renders empty.
   * - `"hidden"`: Omitted on phones.
   *
   * When no column declares `mobile`, roles are inferred automatically from
   * column widths and common keys so every existing table adapts cleanly.
   */
  mobile?: DataTableMobileColumnRole;
  className?: string;
  align?: "left" | "right" | "center";
}

/**
 * Context passed to every row-action `onClick`. `refresh()` re-fires the
 * current fetch with the current filters/sort; call it after a mutation
 * so the table reflects the new state without a manual reload.
 *
 * ⚠️ In static-data mode there is no fetch to re-fire, so `refresh()` only
 * returns to page 0: the rows belong to the caller, and a mutation has to
 * be written back into the array passed as `data`. The table renders the
 * new array on the same render, without it.
 *
 * `clearSelection()` empties the checkbox set, as it does for a bulk action.
 * A row deleted from its own menu may be ticked, and a selection that
 * survives the delete points at a row that no longer exists.
 */
export interface RowActionContext<T = any> {
  /**
   * Back to page one and fetch: what a filter change does.
   */
  refresh: () => void;
  /**
   * Fetch the page again where the reader is, rows kept on screen meanwhile.
   */
  reload: () => void;
  clearSelection: () => void;
  /**
   * Change rows on screen before the server answers. See `OptimisticRows`.
   */
  optimistic: OptimisticRows<T>;
}

export interface RowAction<T> {
  label: string;
  icon?: IconType;
  onClick: (item: T, ctx: RowActionContext) => unknown;
  destructive?: boolean;
  disabled?: (item: T) => boolean;
  /**
   * A short muted note drawn after the label, most often why a `disabled`
   * entry cannot be picked ("No Agent host ready"). A disabled menu item
   * takes no pointer events, so a `title` tooltip on it would never show:
   * the reason has to be on the entry itself.
   */
  hint?: (item: T) => string | undefined;
  /**
   * The key that runs this entry from the keyboard, drawn as a `Kbd` keycap
   * at the end of the entry ("A", "↵"). Only a label: binding the key is the
   * page's own work, as with `DataTableKeyboard.keys`.
   */
  shortcut?: (item: T) => string | undefined;
  /**
   * Whether this entry is the row's current value, for a group that picks
   * one of several - which release the row ships in, which area it sits in.
   * Declaring it renders the entry as a checkbox item, so the check mark and
   * the `aria-checked` both come from the primitive rather than from a
   * marker glued into the label.
   *
   * ⚠️ Omitting it is not the same as returning false. An entry with no
   * `checked` stays an ordinary `menuitem`; one that returns false is a
   * `menuitemcheckbox` that happens to be unchecked, which is what a query
   * by role has to account for.
   *
   * `destructive` is ignored on a checked entry: nothing that picks a value
   * out of a list is also a delete.
   */
  checked?: (item: T) => boolean;
  /**
   * Draw a separator under this entry, when another entry of the menu
   * follows it: a decision that leads the menu, set apart from the verbs
   * under it. The separator above the first destructive entry is drawn
   * without asking. Read by the three-dots menu only, not inside a submenu
   * nor by `rowActionsDisplay: "inline"`.
   */
  separatorAfter?: boolean;
  /**
   * Draw this action as a small text button, its label and its icon, at the
   * end of the row before the three-dots menu, and leave it out of the menu.
   * For the one verb a reader uses on most rows ("Open", "Review"), which a
   * menu would hide behind a click.
   *
   * Under `rowActionsDisplay: "inline"` it keeps its label too, where the
   * other actions are icon buttons.
   *
   * ```tsx
   * rowActions={(row) => [
   *   { label: "Review", icon: Eye, primary: true, onClick: review },
   *   { label: "Archive", onClick: archive },
   * ]}
   * ```
   */
  primary?: boolean;
}

/**
 * A row action that is a submenu: a label, an icon, and the actions it
 * holds. A child may be a group itself, drawn as a submenu inside the
 * submenu: `Agent prompts > Review Epic > Copy`.
 *
 * The discriminant is the presence of `children`, so every caller that
 * returns a plain `RowAction[]` keeps compiling unchanged.
 *
 * ⚠️ A group with no children renders nothing, and does not count towards
 * the row menu existing at all: a row whose only entry is an empty group
 * gets no three-dots trigger. That lets a caller build `children`
 * conditionally without checking whether anything survived. A group whose
 * children are all empty groups is empty too, at any depth.
 */
export interface RowActionGroup<T> {
  label: string;
  icon?: IconType;
  children: RowActionEntry<T>[];
}

export type RowActionEntry<T> = RowAction<T> | RowActionGroup<T>;

/**
 * Context passed to every bulk-action `onClick`. `clearSelection()`
 * empties the checkbox set; `refresh()` re-fires the current fetch.
 */
export interface BulkActionContext<T = any> {
  refresh: () => void;
  reload: () => void;
  clearSelection: () => void;
  optimistic: OptimisticRows<T>;
}

/**
 * A bulk action that is a button: one click, one handler over the selection.
 */
export interface BulkAction<T> {
  label: string;
  icon?: IconType;
  onClick: (selected: T[], ctx: BulkActionContext) => unknown;
  destructive?: boolean;
  /**
   * Whether the action is offered for this selection. Absent means always.
   *
   * Hide, not disable: a disabled button in a three-item pill is a question
   * ("why can't I?"), a missing one is an answer. An action that applies to
   * some of the rows and not others should stay visible and act on the rows
   * it fits, which is what its `onClick` receives the whole selection for.
   */
  visible?: (selected: T[]) => boolean;
  /**
   * How many of the selected rows the action applies to, drawn after its
   * label ("Check-in 3" with five rows selected). The reader sees what a
   * click will touch before making it, which matters for an action that acts
   * on the rows it fits and skips the rest. Absent draws no number.
   *
   * Pair it with `visible: (rows) => count(rows) > 0` so an action that
   * would touch nothing is not offered.
   */
  count?: (selected: T[]) => number;
}

/**
 * A bulk action that is a MENU: the trigger opens a list of choices, each of
 * them a {@link BulkAction} in its own right, and picking one runs its
 * `onClick` over the selection. For "add to release", "move to column",
 * "assign to": one button cannot carry N targets, and the targets are not
 * known when the table renders.
 *
 * `items` produces the choices, synchronously or not. It is called on open
 * intent (pointer enter, focus, or the menu opening, so keyboard and touch
 * are covered) and its result is kept for the life of the selection: a new
 * selection asks again. Both the pending and the failed state are shown
 * inside the menu, and an empty result renders a disabled "nothing to pick"
 * row rather than an empty popup.
 *
 * A union with {@link BulkAction} rather than an optional `items` on it, so
 * a button cannot also be a menu and a menu cannot also be clicked: the two
 * are told apart by `items` being present.
 *
 * ```tsx
 * const addToRelease: BulkMenuAction<Quest> = {
 *   label: "Add to release",
 *   icon: Flag,
 *   // The closure carries the target, so no item type needs a payload.
 *   items: () =>
 *     releases
 *       .filter((release) => !release.releasedAt)
 *       .map((release) => ({
 *         label: release.tag,
 *         onClick: async (quests, ctx) => {
 *           await Promise.all(
 *             quests.map((quest) => attach(quest.id, release.id)),
 *           );
 *           ctx.refresh();
 *           ctx.clearSelection();
 *         },
 *       })),
 * };
 *
 * <DataTable<Quest> bulkActions={[shelve, addToRelease]} />
 * ```
 */
export interface BulkMenuAction<T> {
  label: string;
  icon?: IconType;
  /**
   * Same contract as {@link BulkAction.visible}.
   */
  visible?: (selected: T[]) => boolean;
  /**
   * The choices, produced when the menu is about to open. An async producer
   * shows a loading row until it settles; a rejection shows a failure row and
   * the next open tries again.
   */
  items: () => BulkAction<T>[] | Promise<BulkAction<T>[]>;
}

/**
 * A standalone toolbar action, rendered in the right-hand icon group next to
 * the column picker and separated from the filter area by a divider. Use for
 * table-scoped actions (e.g. "Upload", "New") that aren't tied to a row or a
 * selection.
 *
 * Two forms, chosen per action:
 *
 * - **secondary** (the default): a ghost icon button with the label as its
 *   tooltip, matching the built-in column-picker / refresh controls. A list's
 *   create control is this one, with the `Plus` icon.
 * - **primary** (`primary: true`): a solid `default` button carrying the icon
 *   AND the visible label. For a main action whose icon alone would not say
 *   what it does, such as a deploy, an upload or signing out other sessions.
 *   No tooltip, since the label is already on screen. Below the `sm`
 *   breakpoint the label collapses to the icon and the button keeps its
 *   primary colour, so it still reads as the action.
 */
export interface TableAction {
  icon: IconType;
  label: string;
  onClick: () => void;
  /**
   * The action takes no click. An icon-only (non-primary) action stays
   * focusable and keeps its tooltip while disabled, so `tooltip` can say why.
   */
  disabled?: boolean;
  /**
   * The work this action started is running: the button shows the spinner
   * of `Button`'s `loading` and takes no click until it is false again.
   */
  loading?: boolean;
  /**
   * Render as the table's primary action: a solid labelled button rather
   * than a ghost icon. One per table is the intent; a toolbar with two
   * primary buttons has no primary action.
   */
  primary?: boolean;
  /**
   * Custom tooltip content for a secondary icon button. Defaults to `label`,
   * which remains the button's accessible name (`aria-label`).
   */
  tooltip?: ReactNode;
  /**
   * Extra classes on the toolbar button (for example, an active highlight).
   */
  className?: string;
  /**
   * Extra classes on the toolbar button's icon (for example, a motion-safe
   * animation while an active state holds).
   */
  iconClassName?: string;
}

/**
 * One of the table's two empty states: an icon, a title and a description,
 * centred in the body.
 *
 * Which one is shown is decided by the table, not the caller: a page that
 * came back empty with no filter set means "there is nothing here", and the
 * same page with a filter set means "nothing matched". Those ask the reader
 * for opposite things - create something, or widen the filter - so one
 * sentence for both sends half of them the wrong way. Override the wording
 * per mode, never the choice between them.
 */
export interface DataTableEmptyState {
  icon?: IconType;
  title?: ReactNode;
  description?: ReactNode;
  /**
   * A call to action under the description, typically one `<Button>`.
   *
   * A slot rather than a `{ label, onClick }` pair, because the button an
   * empty state wants is rarely just a button: it opens a dialog, it is a
   * `<Link>`, it is disabled while a permission is loading. The table owns the
   * layout and centring and nothing else.
   *
   * Most useful on {@link DataTableBaseProps.emptyState}, where "there is
   * nothing here" has an obvious answer - create the first one. The no-match
   * side takes it too, for a "Clear filters" button.
   */
  action?: ReactNode;
}

/**
 * Which of the preferences {@link DataTableBaseProps.persistenceKey} stores
 * are actually stored.
 *
 * Every facet defaults to ON, so a table that sets a key and nothing else
 * behaves exactly as it always has. Only name the ones you want OFF.
 *
 * The facets are genuinely different kinds of preference, which is why one
 * switch over all three was the wrong shape. Column layout and sort are what
 * a reader arranged and expects to find again; a filter is what they were
 * looking for last time, and restoring it opens the page narrowed by a
 * question they have already answered - the hazard
 * {@link DataTableFilters.seedValues} names as "landing on last week's
 * stored filter".
 *
 * ⚠️ The footer's page SIZE is not one of these and is always stored with the
 * key. It is a fourth thing, nothing has asked to separate it, and leaving it
 * alone is what keeps this addition invisible to every existing caller.
 *
 * ⚠️ Read where `persistenceKey` is, so treat it as static per call site.
 * Turning a facet off does not delete what it previously wrote: the stored
 * value is simply never read again, because writing on mount is the bug the
 * column and filter effects exist to avoid.
 */
export interface DataTablePersistedFacets {
  /**
   * The filter form's values. Off means the table opens unfiltered every
   * time, whatever the reader last typed or picked. The filters saved under a
   * name are kept either way.
   */
  filters?: boolean;
  /**
   * Which columns are visible, and in what order.
   */
  columns?: boolean;
  /**
   * The sorted column and its direction.
   */
  sort?: boolean;
}

/**
 * How a filter reaches the bar.
 *
 * - `"optional"`, the default: on the bar while it holds a value, and off it
 *   otherwise. The reader adds one from the bar's Filter menu.
 * - `"default"`: the same as `"optional"`. It used to put an empty filter on
 *   the bar from the start; a bar no longer draws a filter that narrows
 *   nothing. Deprecated, leave the mode out.
 * - `"locked"`: always on the bar and never removable. In the Alepha
 *   ecosystem only the search box is locked, through `preset: "search"`.
 *
 * Read once, at mount.
 */
export type DataTableFilterMode = "optional" | "default" | "locked";

/**
 * A ready-made filter. `"search"` is a locked text box with the kit's
 * translated "Search" placeholder and the `Search` icon; its schema is
 * `z.string()`. Any property written beside it wins.
 */
export type DataTableFilterPreset = "search";

/**
 * What every filter field may say about itself, whether it carries a schema
 * or a preset.
 */
export interface DataTableFilterFieldOptions {
  /**
   * What the filter is called: the Filter menu's item, the muted name on a set
   * trigger, and the accessible name of its control. Read every render.
   */
  label?: string;
  /**
   * A sentence about what the filter matches. Read every render.
   */
  description?: string;
  /**
   * Shown while the filter is empty. Without it, `control.clearLabel` ("All
   * areas"), then the label. Read every render.
   */
  placeholder?: string;
  /**
   * Read every render.
   */
  icon?: IconType;
  /**
   * The options of a list filter, for live data (an atom, a fetch). Without
   * it, an enum schema gives the options. Read every render.
   *
   * A function receives the bar's current values, so one filter's options can
   * follow another's choice: an "action" list narrowed to the actions the
   * picked resource types actually have.
   */
  items?:
    | SelectOption[]
    | ((values: Record<string, unknown>) => SelectOption[]);
  /**
   * The label of one option an enum schema gives. Its argument is `any` in
   * the hoisted form; annotate it where a label map needs the literal type.
   * Read every render.
   */
  optionLabel?: (value: any) => string;
  /**
   * How the value may be compared: a preset labelled by the kit, or a list of
   * your own with the default FIRST. The table adds `<key>Op` to its schema,
   * to `fromQuery`, persistence and the Share link, and to the type `fetch`
   * reads. A list's values type as `string` unless it is written `as const`.
   */
  operators?:
    | DataTableFilterOperatorPreset
    | readonly DataTableFilterOperatorOption[];
  /**
   * The key the operator is stored and sent under. Defaults to `<key>Op`. It
   * types as a key of the filters only when written as a literal
   * (`"tagOperator" as const`).
   */
  operatorKey?: string;
  /**
   * The filter has nothing to offer yet (a project with no areas). Set this
   * rather than dropping the key: the key set is read once, at mount. Read
   * every render.
   */
  hidden?: boolean;
  /**
   * See {@link DataTableFilterMode}. `"optional"` when absent.
   */
  mode?: DataTableFilterMode;
  /**
   * A preset leaves this filter as it is: a click on the rail sets the
   * preset's filters and keeps this one's value, and the preset stays lit
   * whatever this one holds. For a filter that scopes the list rather than
   * picks a view of it, a release or the search, so "what is ready in
   * 1.2.0" is browsed preset by preset. All and Clear filters still clear
   * it. `false` when absent.
   */
  keepOnPreset?: boolean;
  /**
   * `false` keeps the filter out of the bar's Filter menu. Meant for a
   * filter naming its `column`: it then opens only from that column's
   * header, and still joins the bar while it holds a value. When no field is
   * left for the menu, the menu's button is not drawn. `true` when absent.
   * Read every render.
   */
  menu?: boolean;
  /**
   * The key of the column this filter belongs to. Its header then carries a
   * funnel that opens the filter in place: a list's options, with its
   * operator switch, a date range's calendar, a text filter's box. The
   * funnel is dim at rest and takes the accent colour while the filter
   * holds a value.
   *
   * The bar is unchanged: a filter set from its header still shows there,
   * so the list is never narrowed with nothing on screen saying why, even
   * with the column scrolled off or hidden. Emptying it from its header takes
   * it back off the bar.
   *
   * Named explicitly rather than matched on the key: a filter and its
   * column are often keyed apart (`roles` against `role`), and a search
   * spanning two columns belongs to neither. A column carries one filter;
   * the first that names it wins. Read every render.
   */
  column?: string;
  /**
   * One end of an open range, for a table with `headerPopup`: two fields
   * naming the same `column`, one `"min"` and one `"max"`, draw ONE pair of
   * boxes, « Min » and « Max », in that column's popup. Either end may stay
   * empty, which a `z.dateRange()` cannot say: each end is its own key, so
   * the server reads `priceMin` and `priceMax` as it reads any filter.
   *
   * The box follows the field's schema: a `z.date()` draws a date box, any
   * other a number box. Without `headerPopup` the field is an ordinary
   * filter. Read every render.
   */
  range?: "min" | "max";
  /**
   * A number filter stored in hundredths and typed in units: the reader types
   * `12.5`, the filter holds `1250`. For an amount kept in cents and read in
   * euros. Read by the `headerPopup` range boxes only.
   */
  cents?: boolean;
  /**
   * Anything else `Control` takes: `clearLabel`, `countLabel`, `searchable`,
   * `inputProps`.
   */
  control?: Omit<ControlProps, "input" | "label">;
}

/**
 * One filter of a `DataTable`: its schema, and how the bar draws it.
 *
 * A field carries a `schema`, a `preset`, or both. The table wraps the schema
 * in `.optional()` itself, since every filter is optional by nature.
 */
export type DataTableFilterField =
  | (DataTableFilterFieldOptions & {
      schema: ZType;
      preset?: DataTableFilterPreset;
    })
  | (DataTableFilterFieldOptions & {
      schema?: ZType;
      preset: DataTableFilterPreset;
    });

/**
 * A table's filters, keyed by the name each one is sent under. Declared as a
 * `const` in the component body, so `tr()` and atoms work, and passed with its
 * type:
 *
 * ```tsx
 * const filterFields = {
 *   search: { preset: "search" },
 *   status: {
 *     schema: z.array(questStatusSchema),
 *     label: "Status",
 *     operators: "is",
 *   },
 * } satisfies DataTableFilterFields;
 *
 * <DataTable<Quest, typeof filterFields>
 *   filters={{ fields: filterFields }}
 *   fetch={({ filters }) => api.list({ query: filters })}
 * />
 * ```
 */
export type DataTableFilterFields = Record<string, DataTableFilterField>;

/**
 * The default for a table's filter fields: none.
 *
 * A record of `never` rather than a permissive one, so an inline `fields`
 * under a bare `<DataTable<Row>>` is a compile error instead of a fetcher
 * whose filters silently type as `any`. TypeScript has no partial inference
 * of type arguments: with the row type written, the fields type is the
 * default, never what was passed.
 */
export type DataTableNoFilterFields = { [key: string]: never };

/**
 * The operator key a field adds, or `never` for a field without operators.
 */
export type DataTableFilterOperatorKey<
  K extends string,
  Field,
> = Field extends { operators: any }
  ? Field extends { operatorKey: infer OK extends string }
    ? string extends OK
      ? never
      : OK
    : `${K}Op`
  : never;

/**
 * The values a field's operator key accepts.
 */
export type DataTableFilterOperatorValues<Field> = Field extends {
  operators: infer O;
}
  ? O extends DataTableFilterOperatorPreset
    ? DataTableFilterOperatorValue<O>
    : O extends readonly { value: infer V }[]
      ? V
      : never
  : never;

/**
 * The schema a field is read with: its own, or `z.string()` for a preset.
 */
export type DataTableFilterFieldSchema<Field> = Field extends {
  schema: infer S extends ZType;
}
  ? S
  : ZodString;

/**
 * The filter values of a table, as `fetch`, the `data` predicate,
 * `initialValues` and `seedValues` read them: one optional key per field, and
 * one per operator key. Untyped fields read as `Record<string, any>`.
 */
export type DataTableFilterValues<F> = string extends keyof F
  ? Record<string, any>
  : {
      [K in keyof F & string]?: Infer<DataTableFilterFieldSchema<F[K]>>;
    } & {
      [
        K in keyof F & string as DataTableFilterOperatorKey<K, F[K]>
      ]?: DataTableFilterOperatorValues<F[K]>;
    };

/**
 * The `z.object` the table builds from its fields, as a type: what `render`'s
 * form is typed with.
 */
export type DataTableFilterSchema<F> = string extends keyof F
  ? ZObject
  : ZObject<
      {
        [K in keyof F & string]: ZodOptional<DataTableFilterFieldSchema<F[K]>>;
      } & {
        [
          K in keyof F & string as DataTableFilterOperatorKey<K, F[K]>
        ]: ZodOptional<ZodString>;
      }
    >;

/**
 * A table's filters: the fields, and how they are seeded.
 *
 * The table builds its filter form from the fields, draws them on its filter
 * bar (in the toolbar, and in a dialog on a phone), persists the values under
 * `persistenceKey` when set, and refetches on every change, debounced.
 *
 * Declare the fields as a `const` in the component body, so `tr()` and atoms
 * work, and pass its type beside the row's: that is what types `fetch`'s
 * filters, the `data` predicate, `initialValues`, `seedValues` and
 * `fromQuery`.
 *
 * ```tsx
 * const filterFields = {
 *   search: { preset: "search" },
 *   status: {
 *     schema: z.array(questStatusSchema),
 *     label: "Status",
 *     icon: CircleDot,
 *     operators: "is", // the table adds `statusOp`
 *     optionLabel: (status: QuestStatus) => statusLabel(status),
 *   },
 *   area: {
 *     schema: z.array(z.string()),
 *     label: "Area",
 *     items: areaItems, // live, from an atom
 *     hidden: areaItems.length === 0,
 *   },
 * } satisfies DataTableFilterFields;
 *
 * <DataTable<Quest, typeof filterFields>
 *   filters={{ fields: filterFields, fromQuery: true }}
 *   fetch={({ filters }) => api.list({ query: filters })}
 * />
 * ```
 *
 * **A filter on the bar is narrowing the list.** One holding a value is drawn,
 * whatever gave it that value and even when it is `hidden`; one holding none
 * is not, and is added from the bar's Filter menu, which opens its list. It
 * leaves again if that list closes with nothing chosen. The cross clears a
 * filter and takes it off the bar.
 *
 * **`mode: "locked"`** is the exception: always on the bar, never removable.
 * In the Alepha ecosystem only the search box is, through `preset: "search"`.
 *
 * The values are remembered under `persistenceKey`, behind the `filters`
 * facet, and the bar follows from them. Clear filters empties every one.
 *
 * With a `persistenceKey`, and a `DialogProvider` above the table, the reader
 * can also keep the current filters under a name: the **Presets** menu, in
 * the Filter menu and in the phone's dialog, saves, applies and deletes one,
 * whatever the `filters` facet says. Applying one replaces every filter.
 */
export interface DataTableFilters<
  F extends DataTableFilterFields = DataTableNoFilterFields,
> {
  /**
   * The filters, as a record of fields each carrying its own schema. See
   * {@link DataTableFilterFields}.
   *
   * The key set, each schema, each preset and each mode are read ONCE, at
   * mount: persistence, `fromQuery` and the form all anchor there. Every other
   * property is read on every render. A key set that changes after mount is
   * warned about in development, because the change would otherwise do
   * nothing.
   */
  fields: F;
  initialValues?: Partial<DataTableFilterValues<F>>;
  /**
   * Filter values that outrank the persisted ones on mount.
   *
   * `initialValues` is what the table starts from when the reader has never
   * chosen anything; a persisted choice wins over it, which is the right
   * default for a preference. This is the opposite case: values the caller
   * derived from *how the reader got here* (typically a URL param on a
   * drill-through link), where landing on last week's stored filter instead
   * would ignore the link that was just clicked.
   *
   * Read once, at mount, exactly like `initialValues`. Change the
   * component's `key` to re-seed on a later arrival.
   *
   * **Transient, and by construction.** Persistence is written from
   * `form:changed` / `form:submit:success` only, never on mount , so a seed
   * shows in the toolbar and narrows the fetch without overwriting the
   * filter the reader chose for themselves last time. Touch any control and
   * the resulting values (seed included) become the stored choice, which is
   * the right moment for it: that is the reader choosing.
   */
  seedValues?: Partial<DataTableFilterValues<F>>;
  /**
   * Fill the filters from the URL query on arrival.
   *
   * `true` reads every param whose name matches a filter key, operator keys
   * included (`?status=done&statusOp=not`); an array narrows that to the keys
   * it names, and a field named there brings its operator key along, since a
   * link read without its operator means the opposite of what it said. Params
   * the filters do not declare are ignored, so the page keeps owning its own
   * (`?tab=`, a locale, a tracking param). Multi-value filters are
   * comma-joined: `?status=new,triaged`.
   *
   * Read once, at mount. A URL carrying at least one filter REPLACES the
   * reader's stored filters rather than adding to them: the link's values are
   * the whole filter, so a link (or a preset's values sent as one) opens
   * exactly the rows it names. A URL carrying none leaves the stored filters
   * as they were, unless it carries `?filters=none`, which means "these
   * filters exactly, none stored": the form a link to the whole, unfiltered
   * list takes. An explicit `seedValues` still outranks the URL.
   *
   * ⚠️ **One-directional, and it has to stay that way.** The URL seeds the
   * filters; the filters NEVER write back. Lore's `?view=kanban` was removed
   * for exactly this (#156): an effect that restored a missing param keyed on
   * the router state, which is a global store, so the render on the way *out*
   * of the page saw the next route's query and bounced the reader straight
   * back. A page cannot tell "nobody has chosen yet" from "we are leaving"
   * while the state lives in the URL. The toolbar's Share item is the write
   * side, and it writes to the clipboard on a click, never to the address bar
   * on a keystroke.
   *
   * Off by default. A page's query params are not its table's filters until
   * the page says so.
   */
  fromQuery?: boolean | readonly (keyof DataTableFilterValues<F> & string)[];
  /**
   * Named sets of filter values, drawn as a rail of buttons beside the table,
   * icon above label. See {@link DataTablePresets}.
   */
  presets?: DataTablePresets<F>;
  /**
   * Draw the filter controls yourself, from the table's form typed from
   * `fields`, instead of the table's filter bar. The escape hatch, for a
   * control the bar cannot draw.
   *
   * With `render`, only each field's `schema` and `preset` are read; the
   * properties that describe the bar (`label`, `icon`, `items`, `mode` and the
   * rest) are ignored.
   */
  render?: (form: FormModel<DataTableFilterSchema<F>>) => ReactNode;
  /**
   * Called with every filter value once on mount (persisted and seeded
   * values included) and again after each change, a reset included.
   *
   * For a filter whose value drives a read the table does not own: a
   * static-data table over a cursor-paged list, where choosing a scope has
   * to refetch from the server rather than narrow the loaded rows. Such a
   * filter is still drawn, counted and persisted like any other; the `data`
   * predicate simply ignores its key. Read every render.
   */
  onChange?: (values: DataTableFilterValues<F>) => void;
}

export interface SortState {
  field: string;
  direction: "asc" | "desc";
}

/**
 * One entry of the table's sort menu: a name the reader understands for an
 * order, and the order itself.
 */
export interface DataTableNamedSort {
  /**
   * What the entry and the toolbar button say: "Newest", "Most urgent".
   */
  label: string;
  /**
   * The order it applies, as the header would: `field` is the sort key
   * sent to the server (or read by a column's `sortValue` on static rows).
   * `null` is the rows as they come, unsorted.
   */
  sort: SortState | null;
  icon?: IconType;
}

/**
 * The toolbar's sort menu (`DataTableBaseProps.sortMenu`): a "Sort: Newest"
 * button opening the named orders a page offers. A pick goes through the
 * table's own sort state, so it is stored under `persistenceKey` and
 * reported to `onSortChange` like a header click.
 */
export interface DataTableSortMenu {
  /**
   * The named orders, in menu order. The button names the one matching the
   * sort in force, and says "Custom" when the reader sorted by a header to
   * an order none of them names.
   */
  items: DataTableNamedSort[];
  /**
   * A sentence at the foot of the menu explaining how the rows are ordered,
   * for an order whose name alone does not say it ("Most urgent puts
   * critical alarms first, then the oldest").
   */
  footer?: ReactNode;
}

/**
 * A key the page binds on the focused row, under
 * `DataTableKeyboard.keys`: listed in the footer's hints, and called with
 * the focused row when pressed.
 */
export interface DataTableKeyBinding<T> {
  /**
   * The key, as `KeyboardEvent.key` reads it, compared without case: `"e"`,
   * `"Delete"`. Pressed with a modifier, it does nothing.
   */
  key: string;
  /**
   * What the hint says the key does: "Edit".
   */
  label: string;
  /**
   * Called with the focused row. Not called while no row has the focus.
   */
  onKey: (item: T) => void;
}

/**
 * The table's keyboard row focus (`DataTableBaseProps.keyboard`), with the
 * page's own hooks on it.
 */
export interface DataTableKeyboard<T> {
  /**
   * Called with the focused row whenever it changes, and with `undefined`
   * when no row has it (a new page, a row that went away).
   */
  onFocusChange?: (item: T | undefined) => void;
  /**
   * The page's own keys, acting on the focused row and listed in the hints
   * after the table's.
   */
  keys?: DataTableKeyBinding<T>[];
  /**
   * Show the key hints in the footer.
   *
   * @default true
   */
  hints?: boolean;
}

export type TableFetcher<
  T,
  F extends DataTableFilterFields = DataTableNoFilterFields,
> = (params: {
  page: number;
  size: number;
  sort?: string;
  filters?: DataTableFilterValues<F>;
  /**
   * Aborted when a newer load supersedes this one (a filter keystroke, a
   * project switch, a refresh). Pass it to the request to stop paying for an
   * answer the table will discard anyway; ignoring it is safe, since a
   * superseded answer is never written.
   */
  signal?: AbortSignal;
}) => Promise<Page<T>>;

/**
 * Where the rows come from. Exactly one of the two.
 *
 * `data` is not sugar over `fetch`: a fetcher closing over an in-memory
 * array cannot work, because the table holds `fetch` in a ref that is
 * deliberately excluded from its load effect (see `fetchRef`), so the
 * closure goes stale the moment the caller's array changes. Static rows
 * therefore bypass the fetch path entirely and are derived synchronously.
 */
export type DataTableSource<
  T,
  F extends DataTableFilterFields = DataTableNoFilterFields,
> =
  | {
      /**
       * Fetcher invoked with paging + sort + filters. Should return an
       * Alepha `Page<T>`.
       */
      fetch: TableFetcher<T, F>;
      data?: never;
      filter?: never;
      loading?: never;
      query?: never;
    }
  | {
      /**
       * Rows the caller already holds. The table filters, sorts and pages
       * them in memory and never issues a request.
       *
       * Use it when the array is the page's data rather than the table's
       * (shared with a chart, a count, an aside), so that one array stays
       * the single source of truth. For anything the reader can outgrow,
       * pass `fetch` and let the server page it.
       */
      data: T[];
      /**
       * Static-data mode only: predicate replacing the built-in field
       * matching, which pairs each filter value with the same-named
       * property (strings as a case-insensitive substring, arrays by
       * membership, everything else strictly), under the field's preset
       * operator when it has one (`not` and `none` negate the match, `all`
       * needs every member).
       *
       * Reach for it as soon as a filter is not a field: a `search` box
       * spanning several columns, a range, a joined label, a field with a
       * custom `operators` list. Only ever called with filter values that
       * are actually set.
       */
      filter?: (item: T, filters: DataTableFilterValues<F>) => boolean;
      /**
       * Static-data mode only: the rows are still on their way. The table
       * draws at once, toolbar, header and skeleton rows, and fills in when
       * `data` arrives, rather than the caller mounting it late (the page
       * pops in) or handing it `[]` (the empty state flashes).
       *
       * ```tsx
       * <DataTable data={rows ?? []} loading={rows === undefined} ... />
       * ```
       *
       * Rows read with `useQuery` pass the query instead: see `query`.
       */
      loading?: boolean;
      /**
       * Static-data mode only: the `useQuery` the rows come from, read for
       * its state. The table is loading while the query has no answer yet
       * (`query.loading && query.data === undefined`), so it draws its
       * skeleton rather than its empty state on the first read, and keeps
       * its rows through a refresh. `data` stays the rows, which are often
       * derived from `query.data` (filtered, mapped), never `query.data`
       * itself.
       *
       * ```tsx
       * const jobs = useQuery({ handler: () => api.listJobs() }, [api]);
       * <DataTable data={jobs.data?.items ?? []} query={jobs} ... />
       * ```
       *
       * The trap it closes: a static table only knows a read is in flight
       * when told, and a caller who forgot `loading` flashed "nothing yet"
       * on every first load.
       */
      query?: { loading: boolean; data?: unknown };
      fetch?: never;
    };

/**
 * One tile of a table's summary panel: a figure, what it counts, and an
 * optional line under it.
 *
 * Preformatted rather than a node, so every tile on every table has the same
 * shape: the label on top, the figure large, the hint under it. The table does
 * no arithmetic and no formatting; hand it the figure as it should read
 * (`formatBytes(size)`, a currency, a date). Anything that is not a figure, a
 * chart or a note, belongs in {@link DataTableSummary.content}.
 */
export interface DataTableStatCard {
  /**
   * What the figure counts. Also the tile's identity, so keep it unique within
   * one summary.
   */
  label: string;
  /**
   * The figure, already formatted.
   */
  value: ReactNode;
  /**
   * A line under the figure: a unit, a comparison, where the number comes
   * from.
   */
  hint?: ReactNode;
  /**
   * An icon beside the label.
   */
  icon?: IconType;
  /**
   * The tile's hue, named like a `tint` badge's: a near-transparent fill and a
   * matching border, with the figure left as body text. For the one tile that
   * asks for attention (a count of failures, an overdue period); an ordinary
   * figure goes without.
   */
  tone?: BadgeTone;
  /**
   * Filter values this tile stands for, which makes it a button: a click
   * sets them on the table's filters and shows them on the bar, and a click
   * while they all hold clears them. The tile is drawn pressed while they
   * hold, so a row of counters reads as the quick filters they are.
   *
   * Keys are the table's filter field names; `{ state: ["failed"] }` on a
   * "Failed" tile.
   *
   * A key set to `undefined` stands for that filter cleared: `{ state:
   * undefined }` on an "All" tile is pressed while no state is picked, and a
   * click clears the state filter, the way back to the whole list from the
   * other tiles of the row.
   */
  filter?: Record<string, unknown>;
}

/**
 * Rows drawn in groups, each under a header row that folds it: the group's
 * label, its row count and a chevron.
 *
 * Groups follow the rows' order: a group starts where its first row is,
 * so a table sorted by the grouped field reads in that order, unless
 * `order` says otherwise. With static `data` the whole set is grouped before
 * it is paged: each page holds the next rows group by group, a group cut by
 * a page break opens the next page under its header again, and the header
 * counts the group over every page. A `fetch` table groups the rows of the
 * page the server sent.
 */
export interface DataTableGroupBy<T> {
  /**
   * The group a row belongs to. Rows answering the same key share a group.
   */
  key: (item: T) => string;
  /**
   * The group's header. Defaults to the key itself.
   */
  label?: (key: string, items: T[]) => ReactNode;
  /**
   * Orders the groups, by key. Absent, a group comes where its first row is.
   */
  order?: (a: string, b: string) => number;
  /**
   * Every group starts folded. The reader's folding is not stored.
   */
  defaultCollapsed?: boolean;
  /**
   * Every group with its row count, in the order they are drawn, for a page
   * whose server counts the groups and sends a group's rows on demand. Each
   * header is drawn even while `data` holds none of its rows, and shows this
   * count; an open group with no row yet draws placeholder rows. `order` is
   * then the order of the rows only.
   */
  groups?: ReadonlyArray<{ key: string; count: number }>;
  /**
   * The keys of the open groups, held by the caller: it knows which rows to
   * read. Absent, the table holds the folding itself.
   */
  expanded?: ReadonlySet<string>;
  /**
   * The reader folded or opened a group: the open groups after it.
   */
  onExpandedChange?: (expanded: ReadonlySet<string>) => void;
  /**
   * What a group's header shows under the table's columns, by column key:
   * figures that line up with the cells below. The label takes the columns
   * before the first of them, and each cell runs up to the next one. A
   * hidden column's cell is not drawn, and a phone draws none.
   */
  cells?: (key: string) => Record<string, ReactNode>;
  /**
   * Reads more rows of an open group holding fewer than its count in
   * `groups`: the table offers it under the group's rows, busy until the
   * promise settles.
   */
  onLoadMore?: (key: string) => void | Promise<void>;
}

/**
 * The fetcher of a table's summary cards.
 *
 * Called with the filters the table's rows answer, so the figures describe the
 * whole filtered set rather than the page on screen, and with a `signal` that
 * aborts when a newer load supersedes this one: hand it to the request
 * (`client.getStats({}, { request: { signal } })`).
 */
export type DataTableSummaryFetcher<
  F extends DataTableFilterFields = DataTableNoFilterFields,
> = (params: {
  filters?: DataTableFilterValues<F>;
  signal: AbortSignal;
}) => Promise<DataTableStatCard[]>;

/**
 * The collapsible panel at the top of a table, above its filter bar: a grid of
 * {@link DataTableStatCard}s, a free node, or both.
 *
 * The cards are either given (`cards`) or fetched (`fetch`), never both: with
 * `fetch` set, `cards` is ignored. A fetched summary reloads whenever the table
 * does (a filter change, Refresh, `refreshSignal`, `pollMs`, a row or bulk
 * action's `refresh()`), and not on a page or a sort, which change what is on
 * screen and not the set the figures describe. It is not fetched while the
 * panel is collapsed; opening it fetches.
 *
 * The panel is hidden when there is nothing to show: no card and no
 * `content`.
 */
export interface DataTableSummary<
  F extends DataTableFilterFields = DataTableNoFilterFields,
> {
  /**
   * The panel's name, on the button that collapses it. Defaults to the kit's
   * translated "Summary".
   */
  title?: string;
  /**
   * Cards the caller already holds. They do not follow the filters; a figure
   * that should is a `fetch`.
   */
  cards?: DataTableStatCard[];
  /**
   * Fetches the cards with the table's current filters. See
   * {@link DataTableSummaryFetcher}.
   */
  fetch?: DataTableSummaryFetcher<F>;
  /**
   * The fetched tiles carry a `hint`. Until they arrive, the placeholders then
   * take the height of a tile with its third line, so the table under the panel
   * does not move.
   */
  hints?: boolean;
  /**
   * Called when `fetch` fails, as `onError` is on `useQuery`. Passing one says
   * the failure is handled here: the `react:action:error` event still fires,
   * flagged `handled`, and a mounted `ActionErrorToaster` does not toast it.
   * An empty one keeps a summary the page can live without quiet.
   *
   * Either way the cards already on screen stay, and a summary that never
   * loaded any is not drawn until a reload succeeds.
   */
  onError?: (error: Error) => void;
  /**
   * Anything else, drawn under the cards, or alone: a chart, a note.
   *
   * A function receives the table's reload counter, for a node that loads
   * its own data and must reload with the table the way fetched cards do:
   * pass `refreshKey` to its query's dependencies. Like a fetch, it is not
   * mounted while the panel is collapsed.
   */
  content?: ReactNode | ((context: DataTableSummaryContext) => ReactNode);
}

/**
 * What a function `content` of {@link DataTableSummary} is called with.
 */
export interface DataTableSummaryContext {
  /**
   * Bumped on every reload of the table's set (a filter change, Refresh,
   * `refreshSignal`, `pollMs`, a row or bulk action's `refresh()`), and not on
   * a page or a sort: the moments a fetched summary reloads.
   */
  refreshKey: number;
}

/**
 * One named set of filter values: "Mine", "Urgent", "Done this week".
 */
export interface DataTablePreset<
  F extends DataTableFilterFields = DataTableNoFilterFields,
> {
  /**
   * Stable identity, for the React key and the button's `data-preset`.
   */
  key: string;
  label: string;
  icon?: IconType;
  /**
   * What the preset selects, in a sentence: the button's tooltip.
   */
  hint?: string;
  /**
   * The filter values the preset sets. Every filter it does not name is
   * cleared, so a preset is the whole filter, never an addition to the
   * reader's.
   */
  values: Partial<DataTableFilterValues<F>>;
  /**
   * The badge in the button's corner, supplied by the caller (the table
   * cannot count rows it has not fetched). Absent or 0 draws no badge.
   */
  count?: number;
  /**
   * `danger` reddens a non-zero badge: something somebody should look at now.
   */
  tone?: "default" | "danger";
  /**
   * A thin rule is drawn between two consecutive presets whose groups differ.
   */
  group?: string;
}

/**
 * The presets of a table's filters, drawn as a rail on its left.
 *
 * - **A click sets the preset's values and clears every other filter**, then
 *   leaves only the preset's filters on the bar, so the bar shows what the
 *   preset is made of and nothing else.
 * - **A preset is lit while the table's values are exactly its values**,
 *   however they got there: by its click, by hand, or by a link
 *   (`fromQuery`). Nothing is added to the URL; a link that carries a
 *   preset's values lights its button by itself. Lists compare as sets, and
 *   an empty value is the same as an absent one.
 * - **"All" closes the rail** and is lit while no filter is set. Its click is
 *   the toolbar's Clear filters.
 *
 * The rail is drawn from `md` up; on a phone the filter dialog is the table's
 * filter surface.
 */
export interface DataTablePresets<
  F extends DataTableFilterFields = DataTableNoFilterFields,
> {
  items: DataTablePreset<F>[];
  /**
   * The "All" button at the bottom of the rail; `false` drops it.
   */
  all?: { label?: string; hint?: string; icon?: IconType } | false;
}
