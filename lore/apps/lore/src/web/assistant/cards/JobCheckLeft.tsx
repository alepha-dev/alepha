import { type TraceRunCheck, TraceRuns } from "@lore/core/schemas";
import { useI18n } from "alepha/react/i18n";

import { LiveFormat } from "../live/LiveFormat.ts";
import { useElapsed } from "./useElapsed.ts";

export interface JobCheckLeftProps {
  check: TraceRunCheck;
}

/**
 * What is left of a running check, by how long it usually takes in the
 * project. Nothing without an earlier run, or once it takes longer.
 */
const JobCheckLeft = (props: JobCheckLeftProps) => {
  const { tr } = useI18n();
  const { check } = props;
  const elapsed = useElapsed(check.startedAt, check.state === "running") ?? 0;
  const left = TraceRuns.leftMs(check, Date.parse(check.startedAt) + elapsed);
  if (left === undefined) return null;
  // By ten seconds: it is a guess, and one that ticks reads as a promise.
  const rounded = Math.ceil(left / 10_000) * 10_000;
  return (
    <span
      data-testid="job-check-left"
      className="text-muted-foreground shrink-0 font-mono text-[11px] tabular-nums"
    >
      {tr("assistant.card.check.left", { args: [LiveFormat.elapsed(rounded)] })}
    </span>
  );
};

export default JobCheckLeft;
