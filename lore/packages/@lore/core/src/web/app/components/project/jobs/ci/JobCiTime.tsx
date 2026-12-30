import { cn } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";

import type { JobCiState } from "../../../../../../api/schemas/jobCiStepSchema.ts";
import { LiveFormat } from "../../../../services/LiveFormat.ts";
import LiveElapsed from "../../../shared/live/LiveElapsed.tsx";

export interface JobCiTimeProps {
  state: JobCiState;
  startedAt?: string;
  ms?: number;
}

const LOOK =
  "text-muted-foreground shrink-0 text-right font-mono text-[11px] tabular-nums";

/**
 * How long a step or a job took, or has run, at the end of its row.
 */
const JobCiTime = (props: JobCiTimeProps) => {
  const { tr } = useI18n();
  if (props.state === "pending") return null;
  if (props.state === "skipped") {
    return (
      <span className={cn(LOOK, "font-sans")}>{tr("jobs.ci.skipped")}</span>
    );
  }
  if (props.state === "running") {
    return (
      <LiveElapsed
        since={props.startedAt}
        className={cn(LOOK, "text-foreground")}
      />
    );
  }
  if (props.ms === undefined) return null;
  return (
    <span className={LOOK}>
      {props.ms < 1000 ? "<1s" : LiveFormat.elapsed(props.ms)}
    </span>
  );
};

export default JobCiTime;
