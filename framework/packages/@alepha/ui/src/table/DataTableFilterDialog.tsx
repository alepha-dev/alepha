import type { FormModel } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { Funnel, Share2 } from "lucide-react";
import type { ReactNode } from "react";
import { useState } from "react";

import { Badge } from "../core/Badge.tsx";
import { Button } from "../core/Button.tsx";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "../core/Dialog.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "../core/Tooltip.tsx";
import { DataTableSavedFiltersButtons } from "./DataTableSavedFiltersButtons.tsx";
import type { DataTableSavedFiltersSource } from "./useDataTableSavedFilters.ts";

export interface DataTableFilterDialogProps {
  /**
   * The table's own filter form. The SAME instance the toolbar bar would
   * render: this component never builds one of its own, or a filter set in
   * here would live in a model `fetch` does not read.
   */
  form: FormModel<any>;
  /**
   * The filter controls, already rendered: the bar in its `dialog` variant,
   * or the caller's `filters.render(form)` output. Passing nodes rather than a
   * callback keeps this component unaware of the `DataTableFilters` shape.
   */
  children: ReactNode;
  /**
   * How many filters currently narrow the list. Renders as a badge on the
   * trigger, and gates Share: sharing means nothing with nothing set.
   */
  activeCount: number;
  /**
   * Whether Reset would change anything: a value set, or a bar that differs
   * from its declaration. Share stays about values.
   */
  canReset: boolean;
  onReset: () => void;
  /**
   * Copy a link that reopens the list with these filters. Same action as the
   * desktop toolbar's menu item: a phone is where a reader is most likely to
   * want to send the view to someone rather than keep it.
   *
   * Absent when the table does not read its filters back from the query, in
   * which case the link would be inert and the button is not rendered at all.
   */
  onShare?: () => void;
  /**
   * Save filters and Load filters, as in `DataTableFilterMenu`.
   */
  saved?: DataTableSavedFiltersSource;
}

/**
 * The filter bar, on a phone.
 *
 * Below `useIsMobile`'s breakpoint the bar's controls cost several rows of
 * height above a table the reader came for (three selects and a search box
 * stack at 412px), so they move behind this trigger and the bar itself is not
 * rendered (feedback #2106).
 *
 * Three decisions worth stating, because each had a plausible opposite:
 *
 * - **Not rendered, not `hidden`.** The controls are form-bound `Control`s, so
 *   a CSS-hidden bar plus a dialog copy would put two inputs on every field:
 *   duplicate ids, two labels pointing at one name. `DataTable` renders the
 *   filters in exactly one place at a time, which is why the switch is
 *   `useIsMobile()` and not a `max-md:hidden` class.
 * - **Applies on change, not on close.** The desktop bar refetches as you type
 *   (debounced, on the alepha event bus rather than on any DOM event, which
 *   is what lets these controls work identically inside a portal). Apply /
 *   Cancel semantics here would be a second behaviour for the same controls,
 *   and would mean the reader's filters behave differently depending on the
 *   width of their screen. Done just closes.
 * - **The trigger carries a count.** A button that looks the same whether or
 *   not three filters are narrowing the list turns a filtered table into one
 *   that looks broken, and on a phone the bar is no longer there to say
 *   otherwise.
 */
export const DataTableFilterDialog = (props: DataTableFilterDialogProps) => {
  const { tr } = useI18n();
  const [open, setOpen] = useState(false);
  const label = tr("dataTable.filters", { default: "Filters" });

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Tooltip>
        <DialogTrigger
          render={
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  size="sm"
                  variant="minimal"
                  className="h-9 gap-1.5 px-2"
                  aria-label={label}
                />
              }
            />
          }
        >
          <Funnel className="size-4" />
          {props.activeCount > 0 && (
            <Badge
              variant="secondary"
              className="h-5 min-w-5 justify-center px-1 text-[10px] tabular-nums"
            >
              {props.activeCount}
            </Badge>
          )}
        </DialogTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{label}</DialogTitle>
          <DialogDescription>
            {tr("dataTable.filtersHint", {
              default: "Changes apply as you make them.",
            })}
          </DialogDescription>
        </DialogHeader>
        {/*
          A filter bar sizes its slots for a ROW (Lore's `FilterSlot` is
          `w-44`), and those widths are wrong stacked in a dialog: three
          176px controls left-aligned in a 348px box read as a broken layout
          rather than a form. A descendant selector outranks the plain class
          on the element, so stretching them here costs no caller a change
          and leaves the desktop bar untouched.

          Two levels, because both shapes occur: slots directly under the
          form, and slots inside one wrapper the caller uses for its own
          `flex flex-wrap`. Deeper than that keeps its own width - a limit,
          not an oversight, since the alternative is a selector broad enough
          to resize things that are not controls.
        */}
        <form
          {...props.form.props}
          className="grid grid-cols-1 gap-3 [&>*]:w-full [&>*>*]:w-full"
        >
          {props.children}
        </form>
        {/* Up to five buttons, in a dialog 384px wide from `sm` up. */}
        <DialogFooter className="sm:flex-wrap">
          {props.saved && <DataTableSavedFiltersButtons source={props.saved} />}
          {props.onShare && (
            <Button
              type="button"
              variant="outlined"
              disabled={props.activeCount === 0}
              onClick={props.onShare}
            >
              <Share2 className="size-4" />
              {tr("dataTable.shareFilters", { default: "Share filters" })}
            </Button>
          )}
          <Button
            type="button"
            variant="outlined"
            disabled={!props.canReset}
            onClick={props.onReset}
          >
            {tr("dataTable.resetFilters", { default: "Reset filters" })}
          </Button>
          <DialogClose render={<Button type="button" />}>
            {tr("dataTable.filtersDone", { default: "Done" })}
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
