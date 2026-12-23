import { useI18n } from "alepha/react/i18n";
import { X } from "lucide-react";
import type { MouseEvent, ReactNode } from "react";

import { Tooltip, TooltipContent, TooltipTrigger } from "../core/Tooltip.tsx";
import { cn } from "../core/utils.ts";

export interface DataTableFilterControlProps {
  /**
   * What this filter is called. Not drawn here - a set select names itself on
   * its trigger through `triggerPrefix` ("Status not Active"), and an empty
   * one through its placeholder - but it names the button ("Clear value:
   * Status"), which is the only accessible name that button will ever have.
   *
   * ⚠️ It was also a hover tooltip on the control, and that was removed on
   * 2026-09-13: once the trigger carries the name, the tooltip repeated what
   * was already on screen.
   */
  label: string;

  /**
   * The filter itself, unchanged: a `Control` with `label=""`, exactly as it
   * is written today. This component adds chrome AROUND a control and never
   * alters one.
   */
  children: ReactNode;

  /**
   * Empty this filter. The bar draws a filter only while it holds a value, so
   * this also takes it off the bar.
   *
   * Absent for a filter that never leaves, the search box: no button is drawn
   * and the control keeps the cross inside its own field.
   */
  onClear?: () => void;

  /**
   * Whether this filter currently holds a value. The cross is drawn only then:
   * a filter just added, its list still open, has nothing to clear.
   */
  active?: boolean;
}

/**
 * One filter's slot in a `DataTable` filter bar: the control, and the
 * cross that clears it.
 *
 * **One box, not a control with a button beside it.** The container draws the
 * border and the control inside is stripped of its own, so the clear action
 * reads as part of the field rather than as a separate thing that happens to
 * be adjacent - which is what a detached button looked like, and why it was
 * never obvious which filter a cross belonged to in a row of four.
 *
 * ```text
 * ( icon  Any status  ▾ │ × )
 * ```
 *
 * ⚠️ Three other designs were built and thrown away on 2026-09-12, and the
 * reasons are worth keeping so they are not re-proposed: a detached trailing
 * button (ambiguous ownership, and it truncated the control it sat beside); a
 * strip of actions sliding out from behind the control on hover (nothing
 * discoverable, and it overlapped whatever the page put above the bar); and
 * an always-present label row carrying the actions (cost a row of labels that
 * `label=""` exists to remove). This is what survived.
 *
 * ⚠️ The control's own `clearable` cross is HIDDEN here whenever `onClear` is
 * given: two identical glyphs a few pixels apart, doing the same thing. Without
 * it nothing is hidden, so the search box keeps the cross every search box has.
 *
 * **One act, clear, and the filter leaves with its value.** The button was
 * staged until #Q6232: a cross emptied the filter, then a struck-through
 * funnel removed the empty box. A bar that draws no empty filter has nothing
 * left for the second.
 *
 * **A middle click anywhere on the box is a click on that button.** It opens no
 * popup and starts no autoscroll. A text filter is no exception, so on Linux a
 * middle click there clears instead of pasting the selection. A filter with no
 * button keeps the browser's middle click, paste included.
 *
 * ⚠️ The tooltip needs a `TooltipProvider` above it, like every other tooltip
 * in this package; `apps/ui` and Lore both mount one in their layout.
 *
 * The value has to clear through `onClear` rather than through the control,
 * because the container is given `active` and cannot reach into the field it
 * wraps - the caller owns the form.
 */
export const DataTableFilterControl = (props: DataTableFilterControlProps) => {
  const { tr } = useI18n();
  const action = props.active ? props.onClear : undefined;
  // ⚠️ Two labels, and they are not the same string. The TOOLTIP names the
  // act and nothing else - it is read beside the filter it belongs to, so
  // repeating that filter's name in it is noise on every hover. The
  // ACCESSIBLE name has to carry the filter, because a screen reader meets
  // these buttons as a list and "Clear value" four times over says which one
  // it is about exactly never.
  const label = String(tr("dataTable.clearValue", { default: "Clear value" }));
  const actionLabel = `${label}: ${props.label}`;

  // A popup the control opens is its React child and not the box's: a middle
  // click in it is not one on the filter.
  const isMiddleClick = (event: MouseEvent<HTMLElement>) =>
    event.button === 1 && event.currentTarget.contains(event.target as Node);
  // Captured, so the control under the pointer never sees the press: a list's
  // trigger opens on any button.
  const swallow = (event: MouseEvent<HTMLElement>) => {
    if (!action || !isMiddleClick(event)) return;
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <div
      onMouseDownCapture={swallow}
      onMouseUpCapture={swallow}
      onAuxClick={(event) => {
        if (!action || !isMiddleClick(event)) return;
        event.preventDefault();
        action();
      }}
      className={cn(
        "bg-background border-border flex items-stretch overflow-hidden rounded-md border",
        // The field's own two states, moved out to the container: it is the
        // thing with a border now, so it has to answer for them.
        "hover:border-border-hover",
        "has-[:focus-visible]:border-ring has-[:focus-visible]:ring-ring/50 has-[:focus-visible]:ring-[3px]",
        // The control keeps its layout and loses only its frame. Every slot
        // is covered because a text filter draws `input`, a select draws
        // `combobox-trigger` and a date range draws `date-trigger`, and a bar
        // mixes the three.
        //
        // ⚠️ The ring has to go as well as the border. Leaving it turns focus
        // into a rounded rectangle floating INSIDE the container, which looks
        // like a rendering bug rather than a focused field.
        "[&_[data-slot=input]]:rounded-none [&_[data-slot=input]]:border-0 [&_[data-slot=input]]:bg-transparent [&_[data-slot=input]]:shadow-none [&_[data-slot=input]]:focus-visible:ring-0",
        "[&_[data-slot=combobox-trigger]]:rounded-none [&_[data-slot=combobox-trigger]]:border-0 [&_[data-slot=combobox-trigger]]:bg-transparent [&_[data-slot=combobox-trigger]]:shadow-none [&_[data-slot=combobox-trigger]]:focus-visible:ring-0",
        "[&_[data-slot=date-trigger]]:rounded-none [&_[data-slot=date-trigger]]:border-0 [&_[data-slot=date-trigger]]:bg-transparent [&_[data-slot=date-trigger]]:shadow-none [&_[data-slot=date-trigger]]:focus-visible:ring-0",
        // A segmented filter (`control: { segmented: true }`) loses its frame
        // the same way, and keeps its muted track, which now fills the box.
        //
        // ⚠️ Its segments size from their labels here. `ControlSelect` always
        // draws it `fullWidth`, whose segments start from a zero basis, and a
        // slot sized to its content then splits the width evenly below what
        // the longest label needs: "Disabled" was drawn against the edge.
        // `basis-auto` keeps the stretch and starts each one from its label.
        "[&_[data-slot=segmented]]:rounded-none [&_[data-slot=segmented]]:border-0",
        "[&_[data-slot=segmented-item]]:basis-auto",
        // See the docblock: the control's own clear cross would be a second,
        // identical glyph beside this one.
        //
        // ⚠️ The margin the trigger keeps for that cross goes with it. Hiding
        // only the button left 24px of blank between the value and the
        // chevron, widening every filter that holds a value.
        props.onClear &&
          '[&_[data-slot="combobox-clear"]]:hidden [&_[data-slot="control-clear"]]:hidden [&_[data-slot="trigger-label"]]:me-0',
      )}
    >
      {/*
        `min-w-0` so the control absorbs the button's width by shrinking
        instead of pushing it out of the slot - a flex child's default
        `min-width: auto` refuses to go below its content.
      */}
      <div className="min-w-0 flex-1">{props.children}</div>
      {action && (
        <>
          {/*
            The divider, and it is doing real work: without it the cross
            floats in the same field as the value and reads as part of it - a
            second caret rather than a separate act. `bg-input` is the
            container's own resting border colour, so the line is that border
            continued inward.
          */}
          <span aria-hidden className="bg-input w-px self-stretch" />
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  className="text-muted-foreground hover:bg-hover hover:text-foreground flex shrink-0 items-center justify-center px-2 focus-visible:outline-none"
                  aria-label={actionLabel}
                  onClick={action}
                />
              }
            >
              <X className="size-3" />
            </TooltipTrigger>
            <TooltipContent>{label}</TooltipContent>
          </Tooltip>
        </>
      )}
    </div>
  );
};
