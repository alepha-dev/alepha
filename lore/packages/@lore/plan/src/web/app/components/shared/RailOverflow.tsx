import { HoverCard, HoverCardContent, HoverCardTrigger } from "@alepha/ui";
import { type ReactNode, useState } from "react";

export interface RailOverflowProps {
  /**
   * The one item the row shows, drawn as it is when it is alone: still a
   * link, still its chip.
   */
  summary: ReactNode;
  /**
   * How many items there are in all; the row reads `+N` for the others.
   */
  count: number;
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
 */
const RailOverflow = (props: RailOverflowProps) => {
  const [open, setOpen] = useState(false);
  return (
    <HoverCard open={open} onOpenChange={setOpen}>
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
          type="button"
          aria-label={props.label}
          aria-expanded={open}
          onClick={() => setOpen(true)}
          className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 shrink-0 rounded-sm text-sm tabular-nums outline-none focus-visible:ring-[3px]"
          data-testid={`${props.testId}-more`}
        >
          +{props.count - 1}
        </button>
      </HoverCardTrigger>
      <HoverCardContent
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
