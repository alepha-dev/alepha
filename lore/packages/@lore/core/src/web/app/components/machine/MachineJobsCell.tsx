import { cn, Tooltip, TooltipContent, TooltipTrigger } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";

import type { MachineSummary } from "../../../../api/schemas/machineResourceSchema.ts";
import { MachineSummaryFormat } from "./machineSummaryFormat.ts";

export interface MachineJobsCellProps {
  jobs: MachineSummary["jobs"];
}

/**
 * A machine's jobs in the Machines list (#Q5273, #Q5525): compact total
 * running over width (`1/5`), one small bar per slot grouped by lane with
 * the busy ones in the warning colour (#Q6754), then the count of jobs that
 * named it and wait (`+2`), highlighted when the write lane is full. The
 * bars are decoration: the count and the tooltip, which lists each lane
 * (`write`, `read`, `chat`), carry the text. Empty for a machine that runs
 * no jobs.
 */
const MachineJobsCell = (props: MachineJobsCellProps) => {
  const { tr } = useI18n();
  const jobs = props.jobs;
  if (!jobs) return null;
  const busy = MachineSummaryFormat.busy(jobs);
  const totalRunning =
    jobs.running.write + jobs.running.read + jobs.running.chat;
  const totalWidth = jobs.width.write + jobs.width.read + jobs.width.chat;
  const lanes = (["write", "read", "chat"] as const).map((lane) => ({
    lane,
    label: tr(`machines.bulk.lane.${lane}`),
    text: `${jobs.running[lane]}/${jobs.width[lane]}`,
    full: jobs.running[lane] >= jobs.width[lane],
  }));
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            className="inline-flex items-center gap-1.5 font-mono text-xs whitespace-nowrap tabular-nums"
            data-testid="machine-jobs"
            data-busy={busy ? "true" : undefined}
          />
        }
      >
        <span className={cn(busy && "text-warning-text font-semibold")}>
          {totalRunning}/{totalWidth}
        </span>
        <span
          className="inline-flex items-center gap-1.5"
          aria-hidden="true"
          data-testid="machine-slots"
        >
          {lanes
            .filter((it) => jobs.width[it.lane] > 0)
            .map((it) => (
              <span
                key={it.lane}
                className="inline-flex items-center gap-px"
                data-lane={it.lane}
              >
                {Array.from({ length: jobs.width[it.lane] }, (_, index) => (
                  <span
                    key={index}
                    className={cn(
                      "h-3 w-1 rounded-[1px]",
                      index < jobs.running[it.lane]
                        ? "bg-warning"
                        : "bg-muted-foreground/30",
                    )}
                    data-busy={
                      index < jobs.running[it.lane] ? "true" : undefined
                    }
                  />
                ))}
              </span>
            ))}
        </span>
        {jobs.queued > 0 && (
          <span className="text-muted-foreground" data-testid="machine-queued">
            +{jobs.queued}
          </span>
        )}
      </TooltipTrigger>
      <TooltipContent>
        <div className="flex flex-col gap-0.5 text-xs">
          <span className="mb-0.5 font-medium opacity-80">
            {tr("machines.jobs.lanes")}
          </span>
          {lanes.map((it) => (
            <span
              key={it.lane}
              className="flex items-center justify-between gap-3"
            >
              <span className="opacity-80">{it.label}</span>
              <span
                className={cn(
                  "font-mono tabular-nums",
                  it.full && "font-semibold",
                )}
              >
                {it.text}
                {it.lane === "write" && busy
                  ? ` (${tr("machines.jobs.busy")})`
                  : ""}
              </span>
            </span>
          ))}
          {jobs.queued > 0 && (
            <span className="mt-0.5 opacity-80">
              {tr("machines.jobs.queued", { args: [String(jobs.queued)] })}
            </span>
          )}
        </div>
      </TooltipContent>
    </Tooltip>
  );
};

export default MachineJobsCell;
