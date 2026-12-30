import { cn } from "@alepha/ui";
import { type TraceRun, TraceRuns } from "@lore/core/schemas";
import { DateTimeProvider } from "alepha/datetime";
import { useInject } from "alepha/react";

import { useElapsed } from "../cards/useElapsed.ts";

export interface LiveProgressProps {
  run: TraceRun | undefined;
  className?: string;
}

/**
 * How far a running command is, on a thin bar (#Q6544). Nothing when it
 * cannot be told.
 */
const LiveProgress = (props: LiveProgressProps) => {
  const dateTime = useInject(DateTimeProvider);
  // A check with earlier runs moves with the time, between two of its events.
  useElapsed(props.run?.checks?.at(-1)?.startedAt, true, 2);
  const progress =
    props.run && TraceRuns.progress(props.run, dateTime.nowMillis());
  if (!props.run || progress === undefined) return null;
  return (
    <span
      data-testid="live-progress"
      className={cn(
        "bg-muted-foreground/15 h-1 shrink-0 overflow-hidden rounded-full",
        props.className,
      )}
    >
      <span
        className={cn(
          "block h-full rounded-full",
          TraceRuns.failed(props.run) ? "bg-danger" : "bg-primary",
        )}
        style={{ width: `${progress * 100}%` }}
      />
    </span>
  );
};

export default LiveProgress;
