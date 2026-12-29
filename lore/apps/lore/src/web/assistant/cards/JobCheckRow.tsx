import { cn } from "@alepha/ui";
import {
  type TraceRunFailure,
  type TraceRunStep,
  TraceRuns,
} from "@lore/core/schemas";
import { useI18n } from "alepha/react/i18n";
import { useState } from "react";

import LiveElapsed from "../live/LiveElapsed.tsx";
import { LiveFormat } from "../live/LiveFormat.ts";
import JobRunBar from "./JobRunBar.tsx";
import JobRunFailures from "./JobRunFailures.tsx";
import JobRunMark from "./JobRunMark.tsx";
import { JobRunView } from "./JobRunView.ts";

export interface JobCheckRowProps {
  step: TraceRunStep;
  /**
   * The check still runs: a step not started yet will.
   */
  live: boolean;
  fileHref?: (failure: TraceRunFailure) => string | undefined;
}

/**
 * One step of a check: how it stands, its tests as they run, and the last
 * lines it printed once opened. A failed step says why without a click.
 */
const JobCheckRow = (props: JobCheckRowProps) => {
  const { numberFormat, tr } = useI18n();
  const { step } = props;
  const running = step.state === "running";
  const failed = step.state === "failed";
  const skipped = step.state === "pending" && !props.live;
  const tests = step.tests;
  const counts = tests ? TraceRuns.counts(tests) : undefined;
  const failures = counts ? Math.max(counts.failed, tests!.failures.length) : 0;
  const lines = step.output ?? [];
  const canOpen = lines.length > 0;
  const [open, setOpen] = useState<boolean | undefined>(undefined);
  const shown = canOpen && (open ?? (failed && failures === 0));

  return (
    <li
      data-testid="job-check-step"
      data-state={skipped ? "skipped" : step.state}
    >
      <button
        type="button"
        disabled={!canOpen}
        aria-expanded={canOpen ? shown : undefined}
        onClick={() => setOpen(!shown)}
        className={cn(
          "flex w-full items-center gap-2 px-2.5 py-1 text-left",
          running && "bg-primary/5",
          canOpen && "hover:bg-hover-weak",
        )}
      >
        <JobRunMark state={skipped ? "skipped" : step.state} />
        <span
          className={cn(
            "max-w-[60%] min-w-0 shrink-0 truncate",
            running || failed
              ? "text-foreground font-medium"
              : step.state === "passed"
                ? "text-foreground/80"
                : "text-muted-foreground",
          )}
        >
          {JobRunView.stepName(step.name)}
        </span>
        {tests && counts ? (
          <>
            {running && (
              <JobRunBar tests={tests} className="mx-1 h-1.5 min-w-8 flex-1" />
            )}
            <span
              title={tr("assistant.card.tests.files", {
                args: [`${counts.filesDone} / ${counts.files}`],
              })}
              className="text-muted-foreground shrink-0 font-mono text-[11px] tabular-nums"
            >
              {tr("assistant.card.tests.passed", {
                args: [numberFormat.format(counts.passed)],
              })}
            </span>
            {failures > 0 && (
              <span className="text-danger-text shrink-0 text-[11px]">
                {tr("assistant.card.tests.failed", {
                  args: [String(failures)],
                })}
              </span>
            )}
            {!running && <span className="flex-1" />}
          </>
        ) : (
          <span className="flex-1" />
        )}
        <span className="text-muted-foreground w-14 shrink-0 text-right font-mono text-[11px] tabular-nums">
          {skipped ? (
            <span className="font-sans">
              {tr("assistant.card.check.skipped")}
            </span>
          ) : running ? (
            <LiveElapsed since={step.startedAt} className="text-foreground" />
          ) : step.ms !== undefined ? (
            LiveFormat.elapsed(step.ms)
          ) : step.usualMs !== undefined ? (
            `~${LiveFormat.elapsed(step.usualMs)}`
          ) : null}
        </span>
      </button>
      {tests && <JobRunFailures tests={tests} fileHref={props.fileHref} />}
      {shown && (
        <div
          data-testid="job-check-output"
          className="border-border bg-background/60 border-y px-3 py-2 font-mono text-[11px] leading-relaxed"
        >
          {lines.map((line, index) => (
            <div
              // Lines of a tail have no identity but their place.
              key={index}
              title={line}
              className={cn(
                "truncate",
                index === lines.length - 1
                  ? "text-foreground/90"
                  : "text-muted-foreground",
              )}
            >
              {line}
            </div>
          ))}
        </div>
      )}
    </li>
  );
};

export default JobCheckRow;
