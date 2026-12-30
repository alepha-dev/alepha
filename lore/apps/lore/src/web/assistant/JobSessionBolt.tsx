import { cn } from "@alepha/ui";

import type { JobSessionState } from "./jobSessionState.ts";

export interface JobSessionBoltProps {
  state: JobSessionState;
  className?: string;
}

/**
 * The pixel bolt on a job session's bot (#Q6118): it says the session is a
 * job, and its chip the job's state. Drawn on whole pixels at its 9px size.
 * Decoration: the bot it sits on names the state.
 */
const JobSessionBolt = (props: JobSessionBoltProps) => {
  const look = LOOKS[props.state];
  return (
    <svg
      viewBox="0 0 9 9"
      aria-hidden="true"
      focusable="false"
      data-testid="assistant-rail-bolt"
      data-state={props.state}
      className={cn("size-[9px]", look.motion, props.className)}
    >
      {look.chip && (
        <rect
          x={look.outlined ? 0.5 : 0}
          y={look.outlined ? 0.5 : 0}
          width={look.outlined ? 8 : 9}
          height={look.outlined ? 8 : 9}
          rx="2"
          className={look.chip}
        />
      )}
      <path
        d={props.state === "failed" ? BROKEN_BOLT : BOLT}
        shapeRendering="crispEdges"
        className={look.bolt}
      />
    </svg>
  );
};

/**
 * Five rows of a 5x5 bolt, and the same with its middle row gone.
 */
const BOLT = "M4 2h2v1h-2zM3 3h2v1h-2zM2 4h5v1h-5zM4 5h2v1h-2zM3 6h2v1h-2z";
const BROKEN_BOLT = "M4 2h2v1h-2zM3 3h2v1h-2zM4 5h2v1h-2zM3 6h2v1h-2z";

const LOOKS: Record<
  JobSessionState,
  { chip?: string; outlined?: boolean; bolt: string; motion?: string }
> = {
  queued: {
    chip: "stroke-muted-foreground fill-none",
    outlined: true,
    bolt: "fill-muted-foreground",
  },
  running: {
    chip: "fill-primary",
    bolt: "fill-primary-foreground",
    motion: "animate-pulse motion-reduce:animate-none",
  },
  waiting: { chip: "fill-warning", bolt: "fill-warning-foreground" },
  silent: { chip: "fill-warning", bolt: "fill-warning-foreground" },
  done: { chip: "fill-muted-foreground/40", bolt: "fill-foreground" },
  failed: { chip: "fill-danger", bolt: "fill-danger-foreground" },
  cancelled: { bolt: "fill-muted-foreground" },
};

export default JobSessionBolt;
