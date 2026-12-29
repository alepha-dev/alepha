import { cn } from "@alepha/ui";
import { type TraceRunCheck, TraceRuns } from "@lore/core/schemas";

import { useElapsed } from "./useElapsed.ts";

export interface JobCheckBarProps {
  check: TraceRunCheck;
}

/**
 * A check's steps in one bar: each as wide as it usually takes, filled as it
 * runs.
 */
const JobCheckBar = (props: JobCheckBarProps) => {
  const { check } = props;
  const live = check.state === "running";
  const elapsed = useElapsed(check.startedAt, live) ?? 0;
  const nowMs = Date.parse(check.startedAt) + elapsed;
  // A step nobody has timed yet is as wide as the middle one.
  const known = check.steps
    .map((step) => step.usualMs ?? step.ms)
    .filter((ms) => ms !== undefined)
    .sort((a, b) => a - b);
  const middle = known[Math.floor(known.length / 2)] ?? 1;

  return (
    <div data-testid="job-check-bar" className="flex h-1 gap-0.5">
      {check.steps.map((step, index) => {
        const running = step.state === "running";
        const failed =
          step.state === "failed" ||
          (step.tests !== undefined && TraceRuns.testsFailed(step.tests));
        const share = TraceRuns.share(
          step,
          step.startedAt ? nowMs - Date.parse(step.startedAt) : 0,
        );
        return (
          <span
            // A step's place is its identity: two may share a name.
            key={index}
            title={step.name}
            className="bg-muted-foreground/15 relative min-w-1 overflow-hidden rounded-full"
            style={{
              flexGrow: Math.max(1, step.usualMs ?? step.ms ?? middle),
              flexBasis: 0,
            }}
          >
            <span
              className={cn(
                "absolute inset-y-0 left-0 overflow-hidden rounded-full",
                failed
                  ? "bg-danger"
                  : step.state === "passed"
                    ? "bg-success"
                    : "bg-primary",
                running && "lore-live-sweep",
              )}
              // Without an earlier run, one that runs fills its place.
              style={{ width: `${(share ?? 1) * 100}%` }}
            />
          </span>
        );
      })}
    </div>
  );
};

export default JobCheckBar;
