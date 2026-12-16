import {
  cn,
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
  TimeAgo,
} from "@alepha/ui";
import { useClient, useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useState } from "react";

import type { ProjectMachineController } from "../../../../api/controllers/ProjectMachineController.ts";
import type { MachineResource } from "../../../../api/schemas/machineResourceSchema.ts";
import type { I18n } from "../../services/I18n.ts";
import DashboardSparkline from "../dashboard/tiles/DashboardSparkline.tsx";

export interface MachineLoadCellProps {
  machine: MachineResource;
  projectId: number;
}

/**
 * A machine's latest load in the Machines list (#Q5273): two thin bars, CPU
 * (or the load per core where the machine reports no CPU percent) and
 * memory, the disk only past 80 %; greyed with its age once the machine is
 * offline. Hovered, the last 24 hours' CPU, hour by hour, read from the
 * metrics only then: an hour is the finest bucket the series keeps, sum only
 * while Lore runs on Workers (Analytics Engine samples); min, max and last,
 * and minute buckets, come back with #Q5311.
 * Empty without the metrics module.
 */
const MachineLoadCell = (props: MachineLoadCellProps) => {
  const { tr } = useI18n<I18n, "en">();
  const api = useClient<ProjectMachineController>();
  const [open, setOpen] = useState(false);
  const load = props.machine.summary?.load;
  const hour = useQuery(
    {
      enabled: open && !!load,
      key: ["machine-metrics-24h", props.projectId, props.machine.id],
      handler: () =>
        api.getMachineMetrics({
          params: { projectId: props.projectId, machine: props.machine.id },
          query: { range: "24h" },
        }),
    },
    [api, open, props.projectId, props.machine.id],
  );
  if (!load) return null;
  const cpuKey = load.cpuFrom === "load" ? "load.1" : "cpu.percent";
  const cores = hour.data?.last?.gauges["cpu.count"];
  const series = (hour.data?.points ?? []).flatMap((point) => {
    const spread = point.gauges[cpuKey];
    if (!spread) return [];
    const value =
      load.cpuFrom === "load"
        ? cores
          ? (spread.avg / cores) * 100
          : undefined
        : spread.avg;
    return value === undefined ? [] : [{ at: point.at, value }];
  });
  const bars: Array<[label: string, value: number, key: string]> = [];
  if (load.cpu !== undefined) {
    bars.push([
      tr(
        load.cpuFrom === "load" ? "machines.load.perCore" : "machines.load.cpu",
      ),
      load.cpu,
      "cpu",
    ]);
  }
  if (load.memory !== undefined) {
    bars.push([tr("machines.load.memory"), load.memory, "memory"]);
  }
  if (load.disk !== undefined && load.disk > 80) {
    bars.push([tr("machines.load.disk"), load.disk, "disk"]);
  }
  const offline = !props.machine.online;
  return (
    <HoverCard onOpenChange={setOpen}>
      <HoverCardTrigger
        delay={200}
        render={
          <div
            className={cn(
              "flex min-w-28 flex-col gap-1",
              offline && "opacity-50 grayscale",
            )}
            data-testid="machine-load"
            data-offline={offline ? "true" : undefined}
          />
        }
      >
        {bars.map(([label, value, key]) => (
          <span key={key} className="flex items-center gap-2 text-[11px]">
            <span className="text-muted-foreground w-8 shrink-0">{label}</span>
            <span className="bg-muted h-1.5 flex-1 overflow-hidden rounded-full">
              <span
                className={cn(
                  "block h-full rounded-full",
                  value >= 90
                    ? "bg-danger"
                    : value >= 75
                      ? "bg-warning"
                      : "bg-primary",
                )}
                style={{ width: `${Math.min(100, Math.max(2, value))}%` }}
              />
            </span>
            <span className="w-8 shrink-0 text-right tabular-nums">
              {Math.round(value)}%
            </span>
          </span>
        ))}
        {offline && (
          <TimeAgo
            value={load.at}
            className="text-muted-foreground text-[11px]"
          />
        )}
      </HoverCardTrigger>
      <HoverCardContent
        side="top"
        className="w-64"
        data-testid="machine-load-card"
      >
        <span className="text-muted-foreground text-xs">
          {tr(
            load.cpuFrom === "load"
              ? "machines.load.hourPerCore"
              : "machines.load.hourCpu",
          )}
        </span>
        {series.length ? (
          <DashboardSparkline series={series} height={48} className="mt-2" />
        ) : (
          <span className="text-muted-foreground mt-2 block text-xs">
            {hour.loading ? "…" : tr("machines.load.noHour")}
          </span>
        )}
      </HoverCardContent>
    </HoverCard>
  );
};

export default MachineLoadCell;
