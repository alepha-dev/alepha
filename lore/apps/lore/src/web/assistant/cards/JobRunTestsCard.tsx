import { cn } from "@alepha/ui";
import {
  type TraceRunFailure,
  type TraceRunTests,
  TraceRuns,
} from "@lore/core/schemas";
import { useI18n } from "alepha/react/i18n";
import { FlaskConical } from "lucide-react";

import LiveElapsed from "../live/LiveElapsed.tsx";
import { LiveFormat } from "../live/LiveFormat.ts";
import LiveRing from "../live/LiveRing.tsx";
import JobRunBar from "./JobRunBar.tsx";
import JobRunFailures from "./JobRunFailures.tsx";
import JobRunShardRow from "./JobRunShardRow.tsx";

export interface JobRunTestsCardProps {
  tests: TraceRunTests;
  label: string;
  fileHref?: (failure: TraceRunFailure) => string | undefined;
}

/**
 * Tests a job runs, counted as they go (#E265, #Q6543): every shard of the
 * suite in one card, each failure as it happens.
 */
const JobRunTestsCard = (props: JobRunTestsCardProps) => {
  const { numberFormat, tr } = useI18n();
  const { tests } = props;
  const counts = TraceRuns.counts(tests);
  const live = TraceRuns.testsLive(tests);
  const failed = TraceRuns.testsFailed(tests);
  const failures = Math.max(counts.failed, tests.failures.length);
  const queued = TraceRuns.queued(tests);
  const starts = tests.shards.map((it) => Date.parse(it.startedAt));
  const startedMs = Math.min(...starts);
  const endedMs = Math.max(
    ...tests.shards.map((it, index) => starts[index]! + (it.ms ?? 0)),
  );
  const numbered = tests.shards.every((it) => it.shard !== undefined);
  const labelOf = (index: number) => {
    const shard = tests.shards[index]!;
    if (!numbered) return shard.folder ?? "/";
    return tr("assistant.card.tests.shard", {
      args: [shard.shard!.split("/")[0]!],
    });
  };

  return (
    <div
      data-testid="job-run-tests-card"
      data-state={live ? "running" : failed ? "failed" : "passed"}
      className="bg-card border-border overflow-hidden rounded-lg border text-xs"
    >
      <div className="flex items-center gap-2 px-2.5 pt-2">
        {live && <LiveRing />}
        <FlaskConical
          aria-hidden="true"
          className={cn(
            "size-3.5 shrink-0",
            failed
              ? "text-danger-text"
              : live
                ? "text-muted-foreground"
                : "text-success-text",
          )}
        />
        <span className="font-medium">{tr("assistant.card.tests.title")}</span>
        <span
          title={props.label}
          className="text-muted-foreground min-w-0 truncate font-mono text-[11px]"
        >
          {props.label}
        </span>
        {live ? (
          <LiveElapsed
            since={tests.shards[starts.indexOf(startedMs)]?.startedAt}
            className="ms-auto"
          />
        ) : (
          <span className="text-muted-foreground ms-auto shrink-0 font-mono text-[11px] tabular-nums">
            {LiveFormat.elapsed(endedMs - startedMs)}
          </span>
        )}
      </div>
      <div className="px-2.5 pt-2">
        <JobRunBar tests={tests} className="h-1.5" />
      </div>
      <div
        data-testid="job-run-counts"
        className="flex flex-wrap items-center gap-x-3 gap-y-1 px-2.5 py-2 text-[11px]"
      >
        <span className="text-success-text tabular-nums">
          {tr("assistant.card.tests.passed", {
            args: [numberFormat.format(counts.passed)],
          })}
        </span>
        {failures > 0 && (
          <span className="text-danger-text font-medium tabular-nums">
            {tr("assistant.card.tests.failed", { args: [String(failures)] })}
          </span>
        )}
        {counts.skipped > 0 && (
          <span className="text-muted-foreground tabular-nums">
            {tr("assistant.card.tests.skipped", {
              args: [String(counts.skipped)],
            })}
          </span>
        )}
        <span className="text-muted-foreground tabular-nums">
          {live
            ? tr("assistant.card.tests.filesLeft", {
                args: [String(Math.max(0, counts.files - counts.filesDone))],
              })
            : tr("assistant.card.tests.files", {
                args: [String(counts.files)],
              })}
        </span>
        {live && (
          <span className="text-muted-foreground ms-auto tabular-nums">
            {Math.floor(counts.share * 100)}%
          </span>
        )}
      </div>
      {tests.shards.length + queued.length > 1 && (
        <ol className="border-border border-t py-1">
          {[
            ...tests.shards.map((shard, index) => ({
              key: shard.run,
              order: numbered ? Number(shard.shard!.split("/")[0]) : index,
              label: labelOf(index),
              shard,
            })),
            ...queued.map((number) => ({
              key: `queued-${number}`,
              order: number,
              label: tr("assistant.card.tests.shard", {
                args: [String(number)],
              }),
              shard: undefined,
            })),
          ]
            .sort((a, b) => a.order - b.order)
            .map((row) => (
              <JobRunShardRow
                key={row.key}
                label={row.label}
                shard={row.shard}
              />
            ))}
        </ol>
      )}
      <JobRunFailures tests={tests} fileHref={props.fileHref} />
    </div>
  );
};

export default JobRunTestsCard;
