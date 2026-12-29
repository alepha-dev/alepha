import { HoverCard, HoverCardContent, HoverCardTrigger } from "@alepha/ui";
import { type ReactNode, useRef, useState } from "react";

export interface RailOverflowProps {
  /**
   * What the row shows, drawn as it is when it is alone: still a link, still
   * its chip. One item, or as many as `shown` says.
   */
  summary: ReactNode;
  /**
   * How many items there are in all; the row reads `+N` for the others.
   */
  count: number;
  /**
   * How many of them `summary` shows.
   *
   * @default 1
   */
  shown?: number;
  /**
   * The `+N` button's accessible name, e.g. "3 pull requests, show all".
   */
  label: string;
  /**
   * Every item, listed in the card.
   */
  children: ReactNode;
  testId: string;
  /**
   * Which edge of the line the card lines up with: `end` in the quest rail,
   * whose values are right-aligned, `start` where they are not.
   */
  align?: "start" | "end";
  /**
   * Told when the card opens and closes, for a row that keeps its summary
   * while its card is open.
   */
  onOpenChange?: (open: boolean) => void;
}

/**
 * A quest rail row holding more than one item (#Q4632): one line, the
 * summary item and a muted `+N`, and on hover or keyboard focus a card
 * listing all of them. The Live row's pattern (#E154), so the rail keeps one
 * line per row however many pull requests or commits a quest carries.
 *
 * The trigger is a span around the whole line rather than a button, as the
 * Live row's is, because the summary keeps its own link (and a pull
 * request's Trust button): a link or a button inside a button is invalid. The
 * `+N` is the line's own button, so the card is reachable by keyboard even
 * when the summary item is not a link; focus on the summary's link opens it
 * too, since focus bubbles to the trigger. A click (or a tap, where there is
 * no hover) on `+N` opens the card rather than toggling it, since a mouse
 * has already opened it by hovering; it closes as a hover card does.
 *
 * Pressed from the keyboard, `+N` also moves the focus into the card: it is
 * drawn at the end of the page, so Tab from the line goes past it, and what
 * it holds (a link, a tag's removal) would be the mouse's alone (#Q6527). The
 * card closes when the focus leaves it, and Escape gives it back to `+N`.
 */
const RailOverflow = (props: RailOverflowProps) => {
  const [open, setOpen] = useState(false);
  const more = useRef<HTMLButtonElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const change = (next: boolean) => {
    if (!next && card.current?.contains(document.activeElement)) {
      more.current?.focus();
    }
    setOpen(next);
    props.onOpenChange?.(next);
  };
  return (
    <HoverCard open={open} onOpenChange={change}>
      <HoverCardTrigger
        delay={150}
        render={
          <span
            className="inline-flex min-w-0 items-center gap-1.5"
            data-testid={`${props.testId}-summary`}
          />
        }
      >
        {props.summary}
        <button
          ref={more}
          type="button"
          aria-label={props.label}
          aria-expanded={open}
          onClick={(event) => {
            change(true);
            // No pointer behind the click: Enter or Space. The card is drawn
            // by the next frame when it was not open yet.
            if (event.detail === 0) {
              requestAnimationFrame(() =>
                card.current
                  ?.querySelector<HTMLElement>("a[href], button")
                  ?.focus(),
              );
            }
          }}
          className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 shrink-0 rounded-sm text-sm tabular-nums outline-none focus-visible:ring-[3px]"
          data-testid={`${props.testId}-more`}
        >
          +{props.count - (props.shown ?? 1)}
        </button>
      </HoverCardTrigger>
      <HoverCardContent
        ref={card}
        onClickCapture={(event) => {
          // A click here may remove what it lands on (a tag). The card keeps
          // the size it had, until it closes, so it does not shrink away from
          // under the pointer, which would close it.
          const { style, offsetWidth, offsetHeight } = event.currentTarget;
          style.minWidth = `${offsetWidth}px`;
          style.minHeight = `${offsetHeight}px`;
        }}
        onBlur={(event) => {
          // Only when the focus went somewhere else on the page: a removed
          // or disabled button drops it with no target, and the card stays.
          const to = event.relatedTarget;
          if (to && !event.currentTarget.contains(to)) {
            setOpen(false);
            props.onOpenChange?.(false);
          }
        }}
        side="bottom"
        align={props.align ?? "end"}
        className="flex w-auto max-w-80 min-w-56 flex-col gap-1.5"
        data-testid={`${props.testId}-card`}
      >
        {props.children}
      </HoverCardContent>
    </HoverCard>
  );
};

export default RailOverflow;
