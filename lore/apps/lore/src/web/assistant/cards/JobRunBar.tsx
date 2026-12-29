import { cn } from "@alepha/ui";
import { type TraceRunTests, TraceRuns } from "@lore/core/schemas";

export interface JobRunBarProps {
  tests: TraceRunTests;
  className?: string;
}

/**
 * How far a test run is: its spec files done, and a red end once one failed.
 */
const JobRunBar = (props: JobRunBarProps) => {
  const counts = TraceRuns.counts(props.tests);
  const live = TraceRuns.testsLive(props.tests);
  const failed = TraceRuns.testsFailed(props.tests);
  return (
    <span
      data-testid="job-run-bar"
      className={cn(
        "bg-muted-foreground/15 flex gap-px overflow-hidden rounded-full",
        props.className,
      )}
    >
      <span
        className={cn(
          "bg-success relative overflow-hidden",
          live && "lore-live-sweep",
        )}
        style={{ width: `${counts.share * 100}%` }}
      />
      {failed && <span className="bg-danger min-w-1.5" />}
    </span>
  );
};

export default JobRunBar;
