import { cn } from "@alepha/ui";
import { DateTimeProvider } from "alepha/datetime";
import { useInject } from "alepha/react";

import { JobCiRuns } from "../../../../../../api/schemas/JobCiRuns.ts";
import type { JobCiRun } from "../../../../../../api/schemas/jobCiRunSchema.ts";
import { useElapsed } from "../../../../hooks/useElapsed.ts";

export interface JobCiProgressProps {
  run: JobCiRun;
  className?: string;
}

/**
 * How far a CI run is, on a thin bar. Nothing when it cannot be told.
 */
const JobCiProgress = (props: JobCiProgressProps) => {
  const dateTime = useInject(DateTimeProvider);
  // It moves with the time, between two reads of the run.
  useElapsed(props.run.startedAt, JobCiRuns.moving(props.run), 2);
  const progress = JobCiRuns.progress(props.run, dateTime.nowMillis());
  if (progress === undefined) return null;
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
          JobCiRuns.failed(props.run) ? "bg-danger" : "bg-primary",
        )}
        style={{ width: `${progress * 100}%` }}
      />
    </span>
  );
};

export default JobCiProgress;
