import type { ZObject, ZType } from "alepha";
import type { FormModel } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { useEffect, useRef, useState } from "react";

import { FilterSlot } from "../core/FilterSlot.tsx";
import { Control } from "../form/Control.tsx";
import { DataTableFilterAdd } from "./DataTableFilterAdd.tsx";
import { DataTableFilterControl } from "./DataTableFilterControl.tsx";
import { isDataTableFilterAddable } from "./dataTableFilterFields.ts";
import type { DataTableFilterMenuProps } from "./DataTableFilterMenu.tsx";
import { isEmptyFilterValue } from "./dataTablePresets.ts";
import type {
  DataTableFilterFieldOptions,
  DataTableFilterPreset,
} from "./dataTableTypes.ts";
import { useDataTableFilterModel } from "./useDataTableFilterModel.tsx";

export interface DataTableFilterBarProps {
  /**
   * The table's filter form. Every `key` below names one of its fields, and
   * so does every operator key.
   */
  form: FormModel<ZObject>;

  /**
   * Every filter, in declaration order: the order the bar draws them in and
   * the Filter menu lists them in.
   */
  fields: DataTableFilterBarField[];

  /**
   * Share and Reset, at the end of the Filter menu. A table passes its own; a
   * bar over another form leaves it out, and its menu only adds.
   */
  actions?: DataTableFilterMenuProps;

  /**
   * @deprecated Ignored. The bar draws the filters that hold a value.
   */
  shown?: readonly string[];

  /**
   * @deprecated Never called. The bar draws the filters that hold a value.
   */
  onShownChange?: (shown: string[], act: boolean) => void;

  /**
   * `"dialog"` draws every filter, each like a locked field, and no Filter menu:
   * the phone dialog is already the on-demand step, and a menu per filter
   * behind that button would be a second one.
   */
  variant?: "bar" | "dialog";
}

/**
 * The filter bar `DataTable` draws from `filters.fields`: the locked filters
 * (the search box), then the filters holding a value, then the Filter menu that
 * adds one.
 *
 * **A filter on the bar is narrowing the list.** One rule, both ways: a filter
 * holding a value, or a non-default operator, is always drawn, however it got
 * it (persistence, a shared link, a preset, a column header) and even when it
 * is `hidden`; a filter holding nothing is not. The bar used to keep the empty
 * ones, so a list reached eleven boxes on two rows with one filter set, and
 * "Any status" beside "Any team" said only that those columns exist (#Q6232).
 *
 * **The one exception is the filter being set.** Picked in the menu, it joins
 * the bar with its list open, and leaves again if the list closes with nothing
 * chosen. The same holds while a list is open on a filter that has just been
 * emptied: it must not vanish under the cursor of a reader about to pick
 * another value. A filter with no list, a text box, is being set while it has
 * the focus.
 *
 * **Operators** are optional per field, and each is a field of its own in the
 * filters schema, `<key>Op` unless `operatorKey` says otherwise. The backend
 * must declare the same key and values; a default operator sends no key at
 * all. See `DataTableFilterOperator` for why it is one switch rather than an
 * EQUAL toggle beside an OR/AND one.
 *
 * A table given `fields` and no `filters.render` mounts it, in the toolbar and
 * in the phone dialog. A page with no table (a report) mounts it over its own
 * form, in a wrapping flex row and under a `TooltipProvider`.
 *
 * Built and settled on the `apps/ui` showcase (`/blocks/data-table/basic`) in #Q2308.
 */
export const DataTableFilterBar = (props: DataTableFilterBarProps) => {
  const { tr } = useI18n();
  const model = useDataTableFilterModel(props.form);
  const {
    values,
    inputs,
    isSet,
    holds,
    isLocked,
    operatorKeyOf,
    operatorOf,
    kindOf,
    emptyTextOf,
    labelOf,
    iconOf,
    clearField,
  } = model;
  const dialog = props.variant === "dialog";
  const root = useRef<HTMLDivElement>(null);
  // The filter to open once React has put it on screen. A REF, not state: the
  // effect below both reads and clears it, and clearing it with `setState`
  // inside an effect is a cascading render. Nothing renders from it.
  const pendingOpen = useRef<string | undefined>(undefined);
  // Which filters held a value at the last commit - see the operator effect.
  const heldValue = useRef<Record<string, boolean>>({});
  // The filter being set: its list is open, or its text box has the focus.
  const [setting, setSetting] = useState<string | undefined>(undefined);
  // The filter whose list or box was just left. A list closes in the SAME
  // event that picks its row, before the form has the value, so whether it is
  // empty is only known in an effect, after the render that close causes, and
  // from the form itself rather than from the values this render was given.
  const [left, setLeft] = useState<
    { key: string; by: "popup" | "blur" } | undefined
  >(undefined);

  useEffect(() => {
    const key = pendingOpen.current;
    if (!key) return;
    pendingOpen.current = undefined;
    // ⚠️ Opening the new filter has to happen from OUT HERE, after the render
    // that mounts it: inside the menu's click handler the control does not
    // exist yet. Driven through the DOM because `Control` exposes no
    // imperative "open" - a combobox owns that state, and a date range's
    // popover owns its own. A filter with no list is focused instead. Scoped
    // to this bar, so two tables on one page cannot open each other's filters.
    const slot = root.current?.querySelector(`[data-filter="${key}"]`);
    const trigger = slot?.querySelector<HTMLElement>(POPUP_TRIGGER);
    if (trigger) {
      trigger.click();
      return;
    }
    slot?.querySelector<HTMLElement>("input, button, [tabindex]")?.focus();
  }, [setting]);

  useEffect(() => {
    // The other way a value empties: unticked inside the list, or cleared by
    // a locked field's own cross, rather than cleared by the button. Only on
    // the transition from set to empty, so a reader who picks "is not" BEFORE
    // picking a value keeps it, and a persisted operator survives the mount
    // it is restored on.
    for (const field of props.fields) {
      const set = isSet(field.key);
      const operatorKey = operatorKeyOf(field);
      if (
        field.operators &&
        heldValue.current[field.key] &&
        !set &&
        values[operatorKey] !== undefined
      ) {
        inputs[operatorKey]?.set(undefined);
      }
      heldValue.current[field.key] = set;
    }
  }, [values]);

  // The focus goes with a filter that leaves the bar, and would land on the
  // page. It goes to the menu the filter came from, unless the reader already
  // moved it somewhere else.
  const focusMenu = (key: string) => {
    const focused = document.activeElement;
    const slot = root.current?.querySelector(`[data-filter="${key}"]`);
    if (
      !focused ||
      focused === document.body ||
      slot?.contains(focused) ||
      focused.closest(POPUP_CONTENT)
    ) {
      root.current?.querySelector<HTMLElement>("[data-filter-menu]")?.focus();
    }
  };

  const leave = (field: DataTableFilterBarField) => {
    clearField(field);
    setSetting((key) => (key === field.key ? undefined : key));
  };

  useEffect(() => {
    if (!left) return;
    const field = props.fields.find((it) => it.key === left.key);
    if (field && isEmptyFilterValue(props.form.currentValues[field.key])) {
      // Its operator goes too: picked with no value under it, it narrows
      // nothing and would keep the filter here.
      // ⚠️ A box left by its blur gives the focus to nobody: this runs in the
      // middle of the focus change, when nothing has it yet, and taking it
      // here would steal it from the field the reader just clicked.
      if (left.by === "popup") focusMenu(field.key);
      // oxlint-disable-next-line react/set-state-in-effect -- the form has the picked value only after the render the closing list causes, see `left`
      leave(field);
      return;
    }
    setSetting((key) => (key === left.key ? undefined : key));
  }, [left]);

  const onBar = props.fields
    .filter(
      (field) =>
        !dialog &&
        !isLocked(field) &&
        (holds(field) || (setting === field.key && !field.hidden)),
    )
    .map((field) => field.key);

  // In the order they joined, not the declared one: an added filter goes to
  // the END, beside the menu that brought it. Added D, C, B, A reads D C B A.
  // Kept in state and corrected during render, so no frame shows the bar
  // without a filter that has just been set.
  const [joined, setJoined] = useState<string[]>(onBar);
  const order = [
    ...joined.filter((key) => onBar.includes(key)),
    ...onBar.filter((key) => !joined.includes(key)),
  ];
  if (order.join() !== joined.join()) setJoined(order);

  // The dialog draws every filter, as declared: nothing there is added or
  // removed. A hidden one narrowing the list is drawn in both, or nothing on
  // screen would say why the list is short.
  const drawn = dialog
    ? props.fields.filter((field) => !field.hidden || holds(field))
    : [
        ...props.fields.filter(
          (field) => isLocked(field) && (!field.hidden || holds(field)),
        ),
        ...order.flatMap(
          (key) => props.fields.find((field) => field.key === key) ?? [],
        ),
      ];

  return (
    // `contents`, so the slots are items of the table's own wrapping row (and
    // of the phone dialog's grid) exactly as a caller's bare fragment is.
    <div ref={root} className="contents">
      {drawn.map((field) => {
        // In the dialog every filter is drawn like a locked one: no clear
        // button, the control's own cross resets it.
        const removable = !dialog && !isLocked(field);
        const operator = operatorOf(field);
        const label = labelOf(field);
        return (
          <FilterSlot
            key={field.key}
            // A text filter is as wide as its placeholder.
            fits={kindOf(field) === "text" ? emptyTextOf(field) : undefined}
          >
            <div
              data-filter={field.key}
              onFocus={(event) => {
                if (removable && !hasPopup(event.currentTarget)) {
                  setSetting(field.key);
                }
              }}
              onBlur={(event) => {
                const slot = event.currentTarget;
                // The window losing the focus blurs the box and leaves it
                // the active element: the reader went to copy the text they
                // are about to paste here.
                if (
                  removable &&
                  !hasPopup(slot) &&
                  !slot.contains(event.relatedTarget) &&
                  !slot.contains(document.activeElement)
                ) {
                  setLeft({ key: field.key, by: "blur" });
                }
              }}
            >
              <DataTableFilterControl
                label={label}
                active={holds(field)}
                // A locked filter is given none, so it keeps the cross
                // inside its own field.
                onClear={
                  removable
                    ? () => {
                        focusMenu(field.key);
                        leave(field);
                      }
                    : undefined
                }
              >
                <Control
                  {...model.controlPropsOf(field)}
                  // The filter's name, as the control's accessible name:
                  // an empty select says only its placeholder, and a set
                  // one only its value. A name the caller gave wins.
                  inputProps={{
                    "aria-label": label,
                    // The slot decides the width (`fits`), and the input
                    // fills it. Its own content width is its `size` in
                    // characters, 20 by default, which follows the font:
                    // the bar moved when the web font arrived (#Q6192).
                    ...(kindOf(field) === "text" ? { size: 1 } : {}),
                    ...field.control?.inputProps,
                  }}
                  // The filter's name, and a non-default operator, muted in
                  // front of the value: "Status: not Active". An empty
                  // select draws no prefix; its placeholder names it. The
                  // colon is a catalog entry because French spaces it.
                  triggerPrefix={[
                    tr("dataTable.filterName", {
                      default: `${label}:`,
                      args: [label],
                    }),
                    operator?.prefix,
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  onPopupOpenChange={
                    removable
                      ? (open) =>
                          open
                            ? setSetting(field.key)
                            : setLeft({ key: field.key, by: "popup" })
                      : undefined
                  }
                />
              </DataTableFilterControl>
            </div>
          </FilterSlot>
        );
      })}

      {!dialog && props.fields.some(isDataTableFilterAddable) && (
        <DataTableFilterAdd
          actions={props.actions}
          items={props.fields
            .filter(
              (field) =>
                isDataTableFilterAddable(field) && !order.includes(field.key),
            )
            .map((field) => ({
              key: field.key,
              label: labelOf(field),
              icon: iconOf(field),
              type: kindOf(field),
            }))}
          onAdd={(key) => {
            pendingOpen.current = key;
            setSetting(key);
          }}
        />
      )}
    </div>
  );
};

const POPUP_TRIGGER =
  '[data-slot="combobox-trigger"], [data-slot="date-trigger"]';

const POPUP_CONTENT =
  '[data-slot="combobox-content"], [data-slot="popover-content"]';

/**
 * Whether a slot's control opens a list or a calendar, which then says when
 * the reader is done with it. A text box, a switch or a segmented control has
 * only the focus to say so.
 */
const hasPopup = (slot: Element): boolean =>
  slot.querySelector(POPUP_TRIGGER) !== null;

/**
 * One filter of the bar: a field of `filters.fields` with its key, as the
 * table hands it over. `schema` is the one the table read at mount, and gives
 * the options of an enum and the kind the Filter menu names.
 */
export interface DataTableFilterBarField extends DataTableFilterFieldOptions {
  /**
   * The form field this filter writes.
   */
  key: string;
  schema?: ZType;
  preset?: DataTableFilterPreset;
}
