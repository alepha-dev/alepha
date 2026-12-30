import { cn } from "@alepha/ui";

import { JobCiRuns } from "../../../../../../api/schemas/JobCiRuns.ts";
import type { JobCiRun } from "../../../../../../api/schemas/jobCiRunSchema.ts";
import type {
  JobCiState,
  JobCiTask,
} from "../../../../../../api/schemas/jobCiStepSchema.ts";
import { useElapsed } from "../../../../hooks/useElapsed.ts";

export interface JobCiBarProps {
  run: JobCiRun;
}

const FILL: Record<JobCiState, string> = {
  passed: "bg-success",
  failed: "bg-danger",
  running: "bg-primary lore-live-sweep",
  skipped: "bg-muted-foreground/30",
  pending: "",
};

/**
 * A run in one bar. One job: a segment per step, as wide as it usually
 * takes. Several: how many passed, failed and run.
 */
const JobCiBar = (props: JobCiBarProps) => {
  const { run } = props;
  const [only] = run.jobs;
  const elapsed = useElapsed(run.startedAt, !JobCiRuns.over(run)) ?? 0;

  if (only && run.jobs.length === 1) {
    const nowMs = run.startedAt ? Date.parse(run.startedAt) + elapsed : 0;
    const tasks = JobCiRuns.tasks(only);
    // A step nobody has timed yet is as wide as the middle one.
    const known = tasks
      .flatMap((it) => it.usualMs ?? it.ms ?? [])
      .toSorted((a, b) => a - b);
    const middle = known[Math.floor(known.length / 2)] ?? 1;
    const share = (task: JobCiTask) => {
      if (task.state === "pending") return 0;
      if (task.state !== "running" || !task.usualMs || !task.startedAt)
        return 1;
      const ran = nowMs - Date.parse(task.startedAt);
      return Math.min(0.96, Math.max(0, ran / task.usualMs));
    };
    return (
      <div data-testid="job-ci-bar" className="flex h-1 gap-px">
        {tasks.map((task, index) => (
          <span
            // A step's place is its identity: two may share a name.
            key={index}
            title={task.name}
            className="bg-muted-foreground/15 relative min-w-0.5 overflow-hidden rounded-full"
            style={{
              flexGrow: Math.max(1, task.usualMs ?? task.ms ?? middle),
              flexBasis: 0,
            }}
          >
            <span
              className={cn(
                "absolute inset-y-0 left-0 overflow-hidden rounded-full",
                FILL[task.state],
              )}
              style={{ width: `${share(task) * 100}%` }}
            />
          </span>
        ))}
      </div>
    );
  }

  const states = ["passed", "failed", "running"] as const;
  return (
    <div
      data-testid="job-ci-bar"
      className="bg-muted-foreground/15 flex h-1 gap-px overflow-hidden rounded-full"
    >
      {states.map((state) => {
        const count = run.jobs.filter((it) => it.state === state).length;
        return count > 0 ? (
          <span
            key={state}
            className={cn("relative min-w-1.5 overflow-hidden", FILL[state])}
            style={{ width: `${(count / run.jobs.length) * 100}%` }}
          />
        ) : null;
      })}
    </div>
  );
};

export default JobCiBar;
