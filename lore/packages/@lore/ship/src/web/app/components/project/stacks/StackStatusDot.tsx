import { cn } from "@alepha/ui";

import type { StackHealth } from "./stackHealth.ts";

export interface StackStatusDotProps {
  state: StackHealth;
  /**
   * What the dot says, for a pointer and a screen reader. Left out when the
   * words are already beside it.
   */
  label?: string;
}

/**
 * The dot before a stack environment or one of its services, drawn like an
 * app's (`AppStatusDot`): green, amber with a ring so that it does not differ
 * by its hue alone, or hollow when nothing is known.
 */
const StackStatusDot = (props: StackStatusDotProps) => (
  <span
    {...(props.label
      ? { role: "img", title: props.label, "aria-label": props.label }
      : { "aria-hidden": true })}
    data-state={props.state}
    className={cn(
      "inline-block size-2 shrink-0 rounded-full",
      props.state === "running" && "bg-emerald-500",
      props.state === "degraded" && "bg-amber-500 ring-2 ring-amber-500/30",
      props.state === "none" &&
        "border-muted-foreground/50 border bg-transparent",
    )}
  />
);

export default StackStatusDot;
