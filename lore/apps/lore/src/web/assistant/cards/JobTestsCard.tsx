import { cn } from "@alepha/ui";
import type { TraceTestFailure, TraceTestsCard } from "@lore/core/schemas";
import type { JobChildCardStep } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import { CircleCheck, CircleX, FlaskConical } from "lucide-react";

import { JobCardFormat } from "./JobCardFormat.ts";
import JobCardFullOutput from "./JobCardFullOutput.tsx";
import JobCardOutputLine from "./JobCardOutputLine.tsx";
import { useElapsed } from "./useElapsed.ts";
import { type JobStepsSource, useJobStepsFull } from "./useJobStepsFull.ts";

export interface JobTestsCardProps {
  step: JobChildCardStep;
  card: TraceTestsCard;
  /**
   * Where the run's full output, every failure in it, is read (#Q5878).
   */
  full?: JobStepsSource;
  /**
   * The code view's link to a failing test's file, when the project has
   * code and the path is the repository's.
   */
  fileHref?: (failure: TraceTestFailure) => string | undefined;
}

/**
 * A Bash call that ran a test runner (#E245, #Q5768): counts as a
 * segmented bar, then each failing test with its `file:line` and its
 * assertion. An all-green run is the header, the bar and the counts.
 */
const JobTestsCard = (props: JobTestsCardProps) => {
  const { tr } = useI18n();
  const card = props.card;
  const whole = useJobStepsFull(props.full);
  const shownWhole = whole.asked && !whole.loading && whole.steps !== undefined;
  const running = props.step.state === "running";
  const elapsed = useElapsed(props.step.startedAt, running);
  const duration = JobCardFormat.duration(
    running ? elapsed : props.step.durationMs,
  );
  // Red when a test failed, a file failed to run, or the command failed
  // after its tests passed (`yarn v` whose build broke): the counts alone
  // can be green on a red run.
  const testsFailed = card.failed > 0 || (card.filesFailed ?? 0) > 0;
  const commandFailed =
    props.step.state === "failed" ||
    (card.exitCode !== undefined && card.exitCode !== 0);
  const failed = testsFailed || commandFailed;
  const more = card.failed - card.failures.length;
  const filesPassed =
    card.files !== undefined ? card.files - (card.filesFailed ?? 0) : 0;
  const segments = [
    { key: "passed", count: card.passed, className: "bg-success" },
    { key: "failed", count: card.failed, className: "bg-danger min-w-1.5" },
    {
      key: "skipped",
      count: card.skipped,
      className: "bg-muted-foreground/40",
    },
  ].filter((it) => it.count > 0);

  return (
    <div
      data-testid="job-tests-card"
      data-state={failed ? "failed" : "passed"}
      className="bg-card border-border overflow-hidden rounded-lg border text-xs"
    >
      <div className="flex items-center gap-2 px-2.5 pt-2">
        <FlaskConical
          aria-hidden="true"
          className={cn(
            "size-3.5 shrink-0",
            failed ? "text-danger-text" : "text-success-text",
          )}
        />
        <span className="font-medium">{tr("assistant.card.tests.title")}</span>
        <code
          title={card.command}
          className="text-muted-foreground min-w-0 truncate font-mono"
        >
          {JobCardFormat.firstLine(card.command)}
        </code>
        {duration && (
          <span className="text-muted-foreground ms-auto shrink-0 font-mono text-[11px]">
            {duration}
          </span>
        )}
      </div>
      <div className="px-2.5 pt-2">
        <div
          data-testid="job-tests-bar"
          className="bg-muted-foreground/15 flex h-1.5 gap-px overflow-hidden rounded-full"
        >
          {segments.map((segment) => (
            <div
              key={segment.key}
              data-segment={segment.key}
              className={segment.className}
              style={{ flexGrow: segment.count, flexBasis: 0 }}
            />
          ))}
        </div>
      </div>
      <div
        data-testid="job-tests-counts"
        className="flex flex-wrap items-center gap-x-3 gap-y-1 px-2.5 py-2 text-[11px]"
      >
        <span className="text-success-text">
          {tr("assistant.card.tests.passed", { args: [String(card.passed)] })}
        </span>
        {card.failed > 0 && (
          <span className="text-danger-text font-medium">
            {tr("assistant.card.tests.failed", { args: [String(card.failed)] })}
          </span>
        )}
        {card.skipped > 0 && (
          <span className="text-muted-foreground">
            {tr("assistant.card.tests.skipped", {
              args: [String(card.skipped)],
            })}
          </span>
        )}
        {card.files !== undefined && (
          <span className="text-muted-foreground">
            {tr("assistant.card.tests.files", { args: [String(card.files)] })}
          </span>
        )}
      </div>
      {failed && (
        <div className="border-border border-t">
          {card.failures.map((failure, index) => {
            const href = props.fileHref?.(failure);
            const location = failure.file
              ? `${JobCardFormat.splitPath(failure.file).name}${
                  failure.line ? `:${failure.line}` : ""
                }`
              : undefined;
            return (
              <div
                // Failures have no id: the runner's order is theirs.
                key={index}
                data-testid="job-tests-failure"
                className="border-border border-b px-2.5 py-2 last:border-b-0"
              >
                <div className="flex items-start gap-2">
                  <CircleX
                    aria-hidden="true"
                    className="text-danger-text mt-0.5 size-3.5 shrink-0"
                  />
                  <span className="text-foreground min-w-0 flex-1 font-medium break-words">
                    {failure.name}
                  </span>
                  {location &&
                    (href ? (
                      <Link
                        href={href}
                        title={failure.file}
                        data-testid="job-tests-file"
                        className="text-muted-foreground hover:text-foreground shrink-0 font-mono text-[11px] hover:underline"
                      >
                        {location}
                      </Link>
                    ) : (
                      <span
                        title={failure.file}
                        data-testid="job-tests-file"
                        className="text-muted-foreground shrink-0 font-mono text-[11px]"
                      >
                        {location}
                      </span>
                    ))}
                </div>
                {failure.message && (
                  <pre className="bg-muted-foreground/5 mt-1.5 ml-5.5 overflow-x-auto rounded px-2 py-1.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap">
                    {failure.message.split("\n").map((line, lineIndex) => {
                      const trimmed = line.trim();
                      const tone =
                        /^Expected\b/.test(trimmed) || /^-(?!-)/.test(trimmed)
                          ? "text-success-text"
                          : /^Received\b/.test(trimmed) ||
                              /^\+(?!\+)/.test(trimmed)
                            ? "text-danger-text"
                            : undefined;
                      return (
                        <div
                          // Lines of one message have no id but their place.
                          key={lineIndex}
                          className={cn("min-h-[1lh]", tone)}
                        >
                          {line}
                        </div>
                      );
                    })}
                  </pre>
                )}
              </div>
            );
          })}
          {!testsFailed && card.outputTail.length > 0 && (
            <div
              data-testid="job-tests-output"
              className="text-foreground/90 border-border border-t px-3 py-2 font-mono text-[11px] leading-relaxed"
            >
              {card.exitCode !== undefined && (
                <div className="text-danger-text">
                  {tr("assistant.card.command.exit", {
                    args: [String(card.exitCode)],
                  })}
                </div>
              )}
              {card.outputTail.map((line, index) => (
                // Lines of a tail have no identity but their place.
                <JobCardOutputLine key={index} line={line} />
              ))}
            </div>
          )}
          {more > 0 && (
            <div
              data-testid="job-tests-more"
              className="text-muted-foreground border-border border-t px-2.5 py-1.5 text-[11px]"
            >
              {tr("assistant.card.tests.more", { args: [String(more)] })}
              {props.full && !shownWhole && (
                <>
                  {" · "}
                  {whole.loading ? (
                    tr("assistant.card.full.loading")
                  ) : (
                    <button
                      type="button"
                      data-testid="job-tests-show-output"
                      onClick={whole.ask}
                      className="hover:text-foreground hover:underline"
                    >
                      {tr("assistant.card.tests.showOutput")}
                    </button>
                  )}
                </>
              )}
            </div>
          )}
          {more > 0 && shownWhole && (
            <JobCardFullOutput step={whole.steps?.[0]} />
          )}
          {filesPassed > 0 && (
            <div
              data-testid="job-tests-files-passed"
              className="text-muted-foreground border-border flex items-center gap-2 border-t px-2.5 py-1.5 text-[11px]"
            >
              <CircleCheck
                aria-hidden="true"
                className="text-success-text size-3.5 shrink-0"
              />
              {tr("assistant.card.tests.filesPassed", {
                args: [String(filesPassed)],
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default JobTestsCard;
