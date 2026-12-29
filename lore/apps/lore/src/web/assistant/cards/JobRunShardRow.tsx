import { cn } from "@alepha/ui";
import type { TraceRunShard } from "@lore/core/schemas";
import { useI18n } from "alepha/react/i18n";

import LiveElapsed from "../live/LiveElapsed.tsx";
import { LiveFormat } from "../live/LiveFormat.ts";
import JobRunMark from "./JobRunMark.tsx";

export interface JobRunShardRowProps {
  /**
   * What tells it from the others: "Shard 2", or its folder.
   */
  label: string;
  /**
   * Absent for a shard no run has started yet.
   */
  shard?: TraceRunShard;
}

/**
 * One shard of a test run, by its spec files done.
 */
const JobRunShardRow = (props: JobRunShardRowProps) => {
  const { tr } = useI18n();
  const { shard } = props;
  const running = shard?.state === "running";
  const failed =
    shard !== undefined && (shard.failed > 0 || shard.filesFailed > 0);
  return (
    <li
      data-testid="job-run-shard"
      data-state={shard?.state ?? "queued"}
      className={cn(
        "flex items-center gap-2 px-2.5 py-1",
        running && "bg-primary/5",
      )}
    >
      <JobRunMark state={shard?.state ?? "pending"} />
      <span
        title={props.label}
        className={cn(
          "max-w-[40%] min-w-12 shrink-0 truncate",
          running ? "font-medium" : "text-muted-foreground",
        )}
      >
        {props.label}
      </span>
      <span className="bg-muted-foreground/15 flex h-1 min-w-8 flex-1 gap-px overflow-hidden rounded-full">
        {shard && (
          <span
            className={shard.state === "passed" ? "bg-success" : "bg-primary"}
            style={{
              width: `${shard.files ? (shard.filesDone / shard.files) * 100 : 0}%`,
            }}
          />
        )}
        {failed && <span className="bg-danger min-w-1.5" />}
      </span>
      <span className="text-muted-foreground w-20 shrink-0 text-right font-mono text-[11px] tabular-nums">
        {shard ? `${shard.filesDone} / ${shard.files}` : null}
      </span>
      <span className="text-muted-foreground w-14 shrink-0 text-right font-mono text-[11px] tabular-nums">
        {!shard ? (
          <span className="font-sans">{tr("assistant.card.tests.queued")}</span>
        ) : running ? (
          <LiveElapsed since={shard.startedAt} className="text-foreground" />
        ) : shard.ms !== undefined ? (
          LiveFormat.elapsed(shard.ms)
        ) : null}
      </span>
    </li>
  );
};

export default JobRunShardRow;
