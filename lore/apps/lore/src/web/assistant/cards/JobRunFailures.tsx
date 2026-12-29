import type { TraceRunFailure, TraceRunTests } from "@lore/core/schemas";
import { TraceRuns } from "@lore/core/schemas";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import { X } from "lucide-react";

import { JobCardFormat } from "./JobCardFormat.ts";

export interface JobRunFailuresProps {
  tests: TraceRunTests;
  /**
   * The code view's link to a failing test's file, when the reader may open
   * it.
   */
  fileHref?: (failure: TraceRunFailure) => string | undefined;
}

/**
 * How many failing tests a card names: past that, the first ones say enough.
 */
const SHOWN = 5;

/**
 * The tests of a run that failed so far (#Q6543), each with its file and its
 * message, while the others still run.
 */
const JobRunFailures = (props: JobRunFailuresProps) => {
  const { tr } = useI18n();
  const failures = props.tests.failures;
  if (failures.length === 0) return null;
  const more =
    Math.max(TraceRuns.counts(props.tests).failed, failures.length) -
    Math.min(SHOWN, failures.length);

  return (
    <>
      {failures.slice(0, SHOWN).map((failure, index) => {
        const { dir, name } = JobCardFormat.splitPath(failure.file);
        const label = failure.line ? `${name}:${failure.line}` : name;
        const href = props.fileHref?.(failure);
        return (
          <div
            // Failures have no id: they stay in the order they came.
            key={index}
            data-testid="job-run-failure"
            className="bg-danger/10 border-border border-t px-2.5 py-1.5"
          >
            <div className="flex items-center gap-2">
              <X
                aria-hidden="true"
                className="text-danger-text size-3.5 shrink-0"
              />
              <span className="min-w-0 truncate font-mono text-[11px]">
                {href ? (
                  <Link
                    href={href}
                    title={`${dir}${name}`}
                    className="text-muted-foreground hover:text-foreground hover:underline"
                  >
                    {label}
                  </Link>
                ) : (
                  <span
                    title={`${dir}${name}`}
                    className="text-muted-foreground"
                  >
                    {label}
                  </span>
                )}
                {failure.name && (
                  <>
                    <span className="text-muted-foreground"> › </span>
                    <span title={failure.name}>{failure.name}</span>
                  </>
                )}
              </span>
            </div>
            {failure.message && (
              <pre className="text-foreground/90 mt-1 max-h-40 overflow-auto ps-5.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap">
                {failure.message}
              </pre>
            )}
          </div>
        );
      })}
      {more > 0 && (
        <div className="bg-danger/10 text-muted-foreground border-border border-t py-1.5 ps-8 pe-2.5 text-[11px]">
          {tr("assistant.card.tests.more", { args: [String(more)] })}
        </div>
      )}
    </>
  );
};

export default JobRunFailures;
