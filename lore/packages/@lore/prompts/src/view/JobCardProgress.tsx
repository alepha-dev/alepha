import { Progress } from "@alepha/ui/view";
import type { HostJobResource } from "@lore/core/schemas";

import { paceText, stepsText, usualText } from "./jobCardText.ts";

export interface JobCardProgressProps {
  job: Pick<
    HostJobResource,
    "status" | "awaitsMachine" | "startedAt" | "steps" | "pace" | "usual"
  >;
  now: number;
}

/**
 * How far a job is: its steps done of total when it counts any, else the
 * time it took against how long its prompt usually takes, filled as
 * `JobUsualBar` does (90% at the 90th percentile, and it holds there). With
 * neither, nothing: the time spent is beside the title.
 */
const JobCardProgress = (props: JobCardProgressProps) => {
  const { status, awaitsMachine, startedAt, steps, pace, usual } = props.job;
  const running = status === "running" && !awaitsMachine;

  if (steps && steps.total > 0) {
    const percent = Math.round((100 * steps.done) / steps.total);
    return (
      <div className="flex flex-col gap-1.5">
        {running && <Progress value={percent} aria-label="Steps done" />}
        <p className="text-muted-foreground tabular-nums">
          {[
            stepsText(steps),
            running && pace ? paceText(pace, steps.unit) : undefined,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      </div>
    );
  }

  if (!running || !usual || !startedAt) {
    return null;
  }
  const elapsed = Math.max(0, (props.now - Date.parse(startedAt)) / 1000);
  const ceiling = Math.max(1, usual.p90);
  const percent = Math.round(90 * Math.min(1, elapsed / ceiling));
  return (
    <div className="flex flex-col gap-1.5">
      <Progress
        value={percent}
        aria-label="Time run, against how long this prompt usually takes"
      />
      <p className="text-muted-foreground tabular-nums">
        {usualText(usual)}
        {elapsed > ceiling && " · longer than usual"}
      </p>
    </div>
  );
};

export default JobCardProgress;
