import type { QuestlineState } from "./questlineLayout.ts";

export interface QuestlineCardHandleProps {
  side: "in" | "out";
  state: QuestlineState;
}

const STATE_HANDLE: Record<QuestlineState, string> = {
  done: "border-emerald-500/60",
  running: "border-amber-500/60",
  ready: "border-primary/70",
  waiting: "border-muted-foreground/35",
  shelved: "border-muted-foreground/25",
  draft: "border-violet-500/50",
};

/**
 * A connection port, centred on the card's edge. Purely decorative today;
 * it is also where a drag-to-link gesture would start.
 */
const QuestlineCardHandle = (props: QuestlineCardHandleProps) => (
  <span
    aria-hidden="true"
    className={`bg-background pointer-events-none absolute top-1/2 size-[9px] -translate-y-1/2 rounded-full border-[1.5px] transition-colors ${props.side === "in" ? "-left-[5px]" : "-right-[5px]"} ${STATE_HANDLE[props.state]}`}
  />
);

export default QuestlineCardHandle;
