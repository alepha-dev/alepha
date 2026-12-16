import { Badge, cn } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";

import type { MachineSummary } from "../../../../api/schemas/machineResourceSchema.ts";
import type { I18n } from "../../services/I18n.ts";
import { MachineSummaryFormat } from "./machineSummaryFormat.ts";

export interface MachineJobsCellProps {
  jobs: MachineSummary["jobs"];
}

/**
 * A machine's jobs in the Machines list (#Q5273): running over width per
 * lane, write then read then chat (`1/1 · 0/3 · 0/1`), and a badge for the
 * jobs queued; a full write lane reads as busy. Empty for a machine that
 * runs no jobs.
 */
const MachineJobsCell = (props: MachineJobsCellProps) => {
  const { tr } = useI18n<I18n, "en">();
  const jobs = props.jobs;
  if (!jobs) return null;
  const busy = MachineSummaryFormat.busy(jobs);
  const lanes = (["write", "read", "chat"] as const).map((lane) => ({
    lane,
    text: `${jobs.running[lane]}/${jobs.width[lane]}`,
    full: jobs.running[lane] >= jobs.width[lane],
  }));
  return (
    <span className="flex items-center gap-2" data-testid="machine-jobs">
      <span
        className="font-mono text-xs"
        title={tr("machines.jobs.lanes")}
        data-busy={busy ? "true" : undefined}
      >
        {lanes.map((it, index) => (
          <span key={it.lane}>
            {index > 0 && <span className="text-muted-foreground"> · </span>}
            <span className={cn(it.full && "text-warning-text font-semibold")}>
              {it.text}
            </span>
          </span>
        ))}
      </span>
      {busy && (
        <Badge variant="tint" tone="warning">
          {tr("machines.jobs.busy")}
        </Badge>
      )}
      {jobs.queued > 0 && (
        <Badge variant="tint" tone="neutral" data-testid="machine-queued">
          {tr("machines.jobs.queued", { args: [String(jobs.queued)] })}
        </Badge>
      )}
    </span>
  );
};

export default MachineJobsCell;
