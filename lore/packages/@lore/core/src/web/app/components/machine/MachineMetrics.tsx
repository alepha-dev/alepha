import { Badge, Card, CardContent, TimeAgo } from "@alepha/ui";
import { AccountPage } from "@alepha/ui/account";
import { Control } from "@alepha/ui/form";
import { z } from "alepha";
import { useQuery } from "alepha/react";
import { useForm } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { useRouter, useRouterState } from "alepha/react/router";
import type { ReactNode } from "react";

import type { I18n } from "../../services/I18n.ts";
import MachineMetricsChart from "./MachineMetricsChart.client.tsx";
import {
  DEFAULT_MACHINE_STATS_RANGE,
  machineStatsRangeSchema,
} from "./machineStatsRangeSchema.ts";
import { useMachine } from "./useMachine.ts";

/**
 * A machine's Metrics tab (#Q5091, #Q5212): the page to watch a Bay by.
 * A range kept in `?range=` (the last hour, day, seven or thirty days), a
 * strip of what the machine is now (online, its last reading, its uptime,
 * its Bay), then one card per gauge: its current value, its min, mean and
 * max over the range, and its chart. The server buckets the range
 * (`getMachineMetrics`), so a month is a few hundred points.
 */
const MachineMetrics = () => {
  const { tr } = useI18n<I18n, "en">();
  const state = useRouterState();
  const { api, project, slug, machine } = useMachine();
  // Untyped on purpose: the tab's route belongs to whichever router
  // mounted the console.
  const router = useRouter<any>();
  // The URL is the state, read here and written on change only: the
  // default is applied where it is read, never written into the URL.
  const asked = machineStatsRangeSchema.safeParse(state.query?.range);
  const range = asked.success ? asked.data : DEFAULT_MACHINE_STATS_RANGE;
  const metrics = useQuery(
    {
      enabled: Boolean(project && slug),
      key: ["project-machine-metrics", project?.id, slug, range],
      keepPreviousData: true,
      handler: async () =>
        project
          ? await api.getMachineMetrics({
              params: { projectId: project.id, machine: slug },
              query: { range },
            })
          : undefined,
    },
    [api, project?.id, slug, range],
  );
  if (!machine) {
    return null;
  }
  const last = metrics.data?.last;
  const uptime = last?.gauges["uptime.seconds"];
  const strip: Array<[string, ReactNode]> = [
    [
      tr("machine.metrics.state"),
      <Badge
        key="state"
        variant="tint"
        tone={machine.online ? "success" : "neutral"}
        data-testid="machine-metrics-state"
      >
        {tr(
          machine.online ? "machines.state.online" : "machines.state.offline",
        )}
      </Badge>,
    ],
    [
      tr("machine.metrics.lastFrame"),
      last ? <TimeAgo value={last.at} /> : tr("machine.metrics.none"),
    ],
    [
      tr("machine.metrics.uptime"),
      typeof uptime === "number"
        ? formatUptime(uptime)
        : tr("machine.metrics.none"),
    ],
    [
      tr("machine.metrics.version"),
      machine.version ?? tr("machine.metrics.none"),
    ],
  ];
  return (
    <AccountPage variant="form" className="max-w-6xl gap-4">
      <div
        className="flex flex-wrap items-center justify-between gap-2"
        data-testid="machine-stats-range"
      >
        {/* Keyed on the range: Back and Forward re-seed the select from
            the URL, which a form seeded once would not follow. */}
        <MachineMetricsRange
          key={range}
          range={range}
          onChange={(value) => {
            void router.push(state.name ?? "", {
              query: { ...state.query, range: value },
            });
          }}
        />
        <span className="text-muted-foreground text-xs">
          {/* Sampled by Analytics Engine (#Q5310), said beside the figures. */}
          {metrics.data?.estimated ? (
            <span data-testid="machine-metrics-estimated">
              {tr("machine.metrics.estimated")} ·{" "}
            </span>
          ) : null}
          {tr("machine.metrics.retention")}
        </span>
      </div>
      <Card>
        <CardContent>
          <dl
            className="grid grid-cols-2 gap-4 sm:grid-cols-4"
            data-testid="machine-metrics-strip"
          >
            {strip.map(([label, value]) => (
              <div key={label} className="flex min-w-0 flex-col gap-1">
                <dt className="text-muted-foreground text-xs">{label}</dt>
                <dd className="truncate text-sm font-semibold">{value}</dd>
              </div>
            ))}
          </dl>
        </CardContent>
      </Card>
      <MachineMetricsChart metrics={metrics.data} loading={metrics.loading} />
    </AccountPage>
  );
};

/** The range select, seeded from the range the URL holds. */
const MachineMetricsRange = (props: {
  range: z.Infer<typeof machineStatsRangeSchema>;
  onChange: (range: string) => void;
}) => {
  const { tr } = useI18n<I18n, "en">();
  const form = useForm(
    {
      schema: z.object({ range: machineStatsRangeSchema }),
      initialValues: { range: props.range },
      keepDirty: false,
      handler: async () => {},
      onChange: (key, value) => {
        if (key === "range" && typeof value === "string") props.onChange(value);
      },
    },
    [],
  );
  return (
    <Control
      input={form.input.range}
      label=""
      inputProps={{ "aria-label": tr("machine.stats.range") }}
      minimal
      size="xs"
      triggerClassName="w-auto"
      items={machineStatsRangeSchema.options.map((value) => ({
        value,
        label: tr(`machine.stats.range.${value}`),
      }))}
    />
  );
};

/** An uptime for a person: `3 d 4 h`, `5 h 12 min`, `42 min`. */
export const formatUptime = (seconds: number): string => {
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  if (days > 0) return `${days} d ${hours % 24} h`;
  if (hours > 0) return `${hours} h ${minutes % 60} min`;
  return `${minutes} min`;
};

export default MachineMetrics;
