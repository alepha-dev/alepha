import { Ban, Circle, CircleCheck, CircleX } from "lucide-react";

import type { TraceRunState } from "../../../../../api/schemas/traceRunSchema.ts";
import LiveRing from "./LiveRing.tsx";

export interface JobRunMarkProps {
  state: TraceRunState | "skipped";
}

/**
 * How a step of a check, or a shard of a test run, a job of a CI run, stands.
 */
const JobRunMark = (props: JobRunMarkProps) => {
  switch (props.state) {
    case "passed":
      return (
        <CircleCheck
          aria-hidden="true"
          className="fill-success text-card size-4 shrink-0"
        />
      );
    case "failed":
      return (
        <CircleX
          aria-hidden="true"
          className="fill-danger text-card size-4 shrink-0"
        />
      );
    case "running":
      return (
        <span className="flex size-4 shrink-0 items-center justify-center">
          <LiveRing className="size-3" />
        </span>
      );
    case "pending":
      return (
        <Circle
          aria-hidden="true"
          className="text-muted-foreground/60 size-4 shrink-0"
        />
      );
    default:
      return (
        <Ban
          aria-hidden="true"
          className="text-muted-foreground/60 mx-px size-3.5 shrink-0"
        />
      );
  }
};

export default JobRunMark;
