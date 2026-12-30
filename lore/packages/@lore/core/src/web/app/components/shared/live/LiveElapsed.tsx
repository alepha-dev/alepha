import { cn } from "@alepha/ui";

import { useElapsed } from "../../../hooks/useElapsed.ts";
import { LiveFormat } from "../../../services/LiveFormat.ts";

export interface LiveElapsedProps {
  /**
   * When what it times began: nothing is drawn without it.
   */
  since?: string;
  className?: string;
}

/**
 * How long something has run, counted every second. Its own component, so a
 * tick renders the time and nothing around it.
 */
const LiveElapsed = (props: LiveElapsedProps) => {
  const elapsed = useElapsed(props.since, true);
  if (elapsed === undefined) return null;
  return (
    <span
      data-testid="live-elapsed"
      className={cn(
        "text-muted-foreground shrink-0 font-mono text-[11px] tabular-nums",
        props.className,
      )}
    >
      {LiveFormat.elapsed(elapsed)}
    </span>
  );
};

export default LiveElapsed;
