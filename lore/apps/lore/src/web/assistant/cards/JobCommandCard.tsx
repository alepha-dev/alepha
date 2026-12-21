import { cn } from "@alepha/ui";
import type { TraceShellFields } from "@lore/core/schemas";
import type { JobChildCardStep } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { Check, ChevronDown, ChevronRight, Copy } from "lucide-react";
import { useState } from "react";

import { JobCardFormat } from "./JobCardFormat.ts";
import JobCardFullOutput from "./JobCardFullOutput.tsx";
import JobCardOutputLine from "./JobCardOutputLine.tsx";
import { useElapsed } from "./useElapsed.ts";
import { type JobStepsSource, useJobStepsFull } from "./useJobStepsFull.ts";

export interface JobCommandCardProps {
  step: JobChildCardStep;
  card: TraceShellFields;
  /**
   * Where the step's full output is read, when the viewer may read it
   * (`machine:read`, #Q5878).
   */
  full?: JobStepsSource;
}

/**
 * A Bash call in a job session (#E245, #Q5767): quiet when it passed (one
 * collapsed line, a click shows the output's tail), loud when it failed
 * (red, expanded on the last lines, Copy and Show all), counting up while
 * it runs.
 */
const JobCommandCard = (props: JobCommandCardProps) => {
  const { tr } = useI18n();
  const running = props.step.state === "running";
  const failed =
    props.step.state === "failed" ||
    (props.card.exitCode !== undefined && props.card.exitCode !== 0);
  const [open, setOpen] = useState<boolean | undefined>(undefined);
  const [copied, setCopied] = useState(false);
  const whole = useJobStepsFull(props.full);
  const shownWhole = whole.asked && !whole.loading && whole.steps !== undefined;
  const elapsed = useElapsed(props.step.startedAt, running);
  const expanded = open ?? failed;
  const hasOutput = props.card.outputTail.length > 0;

  const duration = JobCardFormat.duration(
    running ? elapsed : props.step.durationMs,
  );
  const status = running
    ? tr("assistant.card.command.running")
    : props.card.exitCode !== undefined
      ? tr("assistant.card.command.exit", {
          args: [String(props.card.exitCode)],
        })
      : failed
        ? tr("assistant.card.command.failed")
        : undefined;
  const meta = [status, duration].filter(Boolean).join(" · ");

  const handleCopy = () => {
    void navigator.clipboard?.writeText(props.card.command).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <div
      data-testid="job-command-card"
      data-state={running ? "running" : failed ? "failed" : "passed"}
      className="bg-card border-border overflow-hidden rounded-lg border text-xs"
    >
      <div
        className={cn(
          "flex items-center gap-2 px-2.5 py-1.5",
          failed && "bg-danger/10",
        )}
      >
        <button
          type="button"
          data-testid="job-command-toggle"
          aria-expanded={expanded}
          disabled={!hasOutput}
          onClick={() => setOpen(!expanded)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left disabled:cursor-default"
        >
          {hasOutput ? (
            expanded ? (
              <ChevronDown className="text-muted-foreground size-3.5 shrink-0" />
            ) : (
              <ChevronRight className="text-muted-foreground size-3.5 shrink-0" />
            )
          ) : null}
          {running ? (
            <span
              data-testid="job-command-ring"
              aria-hidden="true"
              className="border-primary size-2.5 shrink-0 animate-pulse rounded-full border-2"
            />
          ) : (
            <span
              data-testid="job-command-dot"
              aria-hidden="true"
              className={cn(
                "size-2 shrink-0 rounded-full",
                failed ? "bg-danger" : "bg-success",
              )}
            />
          )}
          <code
            title={props.card.command}
            className={cn(
              "min-w-0 truncate font-mono",
              failed ? "text-foreground" : "text-muted-foreground",
            )}
          >
            <span className="text-muted-foreground">$ </span>
            {JobCardFormat.firstLine(props.card.command)}
          </code>
        </button>
        {meta && (
          <span
            data-testid="job-command-meta"
            className={cn(
              "shrink-0 font-mono text-[11px]",
              failed ? "text-danger-text" : "text-muted-foreground",
            )}
          >
            {meta}
          </span>
        )}
        {failed && (
          <button
            type="button"
            data-testid="job-command-copy"
            onClick={handleCopy}
            className="text-muted-foreground hover:text-foreground inline-flex shrink-0 items-center gap-1 text-[11px] hover:underline"
          >
            {copied ? (
              <Check className="text-success-text size-3" aria-hidden="true" />
            ) : (
              <Copy className="size-3" aria-hidden="true" />
            )}
            {copied
              ? tr("assistant.card.command.copied")
              : tr("assistant.card.command.copy")}
          </button>
        )}
      </div>
      {expanded && hasOutput && (
        <div className="border-border border-t">
          {shownWhole ? (
            <JobCardFullOutput step={whole.steps?.[0]} />
          ) : (
            <div
              data-testid="job-command-output"
              className="text-foreground/90 max-h-64 overflow-auto px-3 py-2 font-mono text-[11px] leading-relaxed"
            >
              {props.card.outputTail.map((line, index) => (
                // Lines of a tail have no identity but their place.
                <JobCardOutputLine key={index} line={line} />
              ))}
            </div>
          )}
          {!shownWhole &&
            props.card.outputLines > props.card.outputTail.length && (
              <div className="border-border text-muted-foreground flex items-center gap-2 border-t px-3 py-1 text-[11px]">
                <span data-testid="job-command-footer">
                  {tr("assistant.card.command.lastLines", {
                    args: [
                      String(props.card.outputTail.length),
                      String(props.card.outputLines),
                    ],
                  })}
                </span>
                {props.full && (
                  <button
                    type="button"
                    data-testid="job-command-show-all"
                    disabled={whole.loading}
                    onClick={whole.ask}
                    className="hover:text-foreground ms-auto hover:underline"
                  >
                    {whole.loading
                      ? tr("assistant.card.full.loading")
                      : tr("assistant.card.command.showAll")}
                  </button>
                )}
              </div>
            )}
        </div>
      )}
    </div>
  );
};

export default JobCommandCard;
