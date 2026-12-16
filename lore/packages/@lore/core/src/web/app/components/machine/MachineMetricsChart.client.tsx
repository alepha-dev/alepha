import { Card, CardContent } from "@alepha/ui";
import {
  type ChartConfig,
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
} from "@alepha/ui/chart";
import { DateTimeProvider } from "alepha/datetime";
import { useInject } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts";

import type { MachineMetricsResource } from "../../../../api/schemas/machineResourceSchema.ts";
import type { I18n } from "../../services/I18n.ts";

export interface MachineMetricsChartProps {
  metrics?: MachineMetricsResource;
  loading?: boolean;
}

type Group = "cpu" | "memory" | "disk" | "load";

/** The gauges a card draws: the first one is its headline. */
const GROUPS: Array<{
  key: Group;
  gauges: string[];
  percent: boolean;
  used?: [string, string];
}> = [
  { key: "cpu", gauges: ["cpu.percent"], percent: true },
  {
    key: "memory",
    gauges: ["memory.percent"],
    percent: true,
    used: ["memory.used", "memory.total"],
  },
  {
    key: "disk",
    gauges: ["disk.percent"],
    percent: true,
    used: ["disk.used", "disk.total"],
  },
  { key: "load", gauges: ["load.1", "load.5", "load.15"], percent: false },
];

/**
 * A machine's gauges over a range (#Q5212): one card per gauge, titled,
 * with its current value, its mean over the range, and its chart, the
 * bucket's mean for a percent, the three load averages for the load.
 * Points come bucketed from the server.
 *
 * Sum only while Lore runs on Workers (Analytics Engine samples); min, max
 * and last come back with #Q5311: the min · avg · max line and the peak
 * line are drawn only where the server sends a min and a max, which it
 * does not until then (#Q5310).
 */
const MachineMetricsChart = (props: MachineMetricsChartProps) => {
  const { tr } = useI18n<I18n, "en">();
  const dateTime = useInject(DateTimeProvider);
  const metrics = props.metrics;
  if (!metrics) {
    return null;
  }
  if (!metrics.points.some((point) => Object.keys(point.gauges).length > 0)) {
    return (
      <Card>
        <CardContent>
          <p
            className="text-muted-foreground py-6 text-center text-sm"
            data-testid="machine-metrics-empty"
          >
            {tr("machine.chart.empty")}
          </p>
        </CardContent>
      </Card>
    );
  }
  const long = metrics.range === "7d" || metrics.range === "30d";
  const tick = (at: string) => dateTime.of(at).format(long ? "DD/MM" : "HH:mm");
  const label = (at: unknown) =>
    dateTime.of(String(at)).format(long ? "DD/MM HH:mm" : "HH:mm");
  const value = (gauge: string, percent: boolean, of?: number) => {
    const it = of ?? metrics.last?.gauges[gauge];
    if (typeof it !== "number") return tr("machine.metrics.none");
    return percent ? `${round(it)}%` : String(round(it));
  };
  const titles: Record<Group, string> = {
    cpu: tr("machine.chart.title.cpu"),
    memory: tr("machine.chart.title.memory"),
    disk: tr("machine.chart.title.disk"),
    load: tr("machine.chart.title.load"),
  };
  const lines: Record<string, string> = {
    avg: tr("machine.metrics.avg"),
    max: tr("machine.metrics.max"),
    "load.1": tr("machine.metrics.load.1"),
    "load.5": tr("machine.metrics.load.5"),
    "load.15": tr("machine.metrics.load.15"),
  };
  return (
    <div className="grid gap-4 lg:grid-cols-2" data-testid="machine-metrics">
      {GROUPS.filter((group) =>
        group.gauges.some((gauge) => metrics.summary[gauge]),
      ).map((group) => {
        const head = group.gauges[0]!;
        const spread = metrics.summary[head];
        // The peak line only where the store keeps a max (#Q5311).
        const peaks = metrics.points.some(
          (point) => point.gauges[head]?.max !== undefined,
        );
        const series = group.percent
          ? peaks
            ? ["avg", "max"]
            : ["avg"]
          : group.gauges;
        // A line of one point draws nothing: the last hour is one bucket
        // while hours are the finest the store keeps (#Q5311).
        const sparse =
          metrics.points.filter((point) => point.gauges[head]).length < 2;
        const data = metrics.points.map((point) => ({
          at: point.at,
          ...(group.percent
            ? {
                avg: point.gauges[head]?.avg,
                max: point.gauges[head]?.max,
              }
            : Object.fromEntries(
                group.gauges.map((gauge) => [
                  key(gauge),
                  point.gauges[gauge]?.avg,
                ]),
              )),
        }));
        const config = Object.fromEntries(
          series.map((name, index) => [
            key(name),
            { label: lines[name], color: `var(--chart-${index + 1})` },
          ]),
        ) satisfies ChartConfig;
        const used = group.used?.map((gauge) => metrics.last?.gauges[gauge]);
        const cpus = metrics.last?.gauges["cpu.count"];
        return (
          <Card key={group.key} data-testid={`machine-metrics-${group.key}`}>
            <CardContent className="flex flex-col gap-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="text-sm font-semibold">
                  {titles[group.key]}
                  {group.percent ? " (%)" : ""}
                </h3>
                <span
                  className="text-2xl font-semibold tabular-nums"
                  data-testid={`machine-metrics-${group.key}-current`}
                >
                  {value(head, group.percent)}
                </span>
              </div>
              <div className="text-muted-foreground flex flex-wrap justify-between gap-2 text-xs">
                <span data-testid={`machine-metrics-${group.key}-spread`}>
                  {spread
                    ? spread.min !== undefined && spread.max !== undefined
                      ? tr("machine.metrics.spread", {
                          args: [
                            value(head, group.percent, spread.min),
                            value(head, group.percent, spread.avg),
                            value(head, group.percent, spread.max),
                          ],
                        })
                      : tr("machine.metrics.mean", {
                          args: [value(head, group.percent, spread.avg)],
                        })
                    : null}
                </span>
                <span>
                  {used &&
                  typeof used[0] === "number" &&
                  typeof used[1] === "number"
                    ? tr("machine.metrics.used", {
                        args: [bytes(used[0]), bytes(used[1])],
                      })
                    : group.key === "load" && typeof cpus === "number"
                      ? tr("machine.metrics.cpus", { args: [String(cpus)] })
                      : null}
                </span>
              </div>
              <ChartContainer config={config} className="h-44 w-full">
                <LineChart data={data}>
                  <CartesianGrid vertical={false} />
                  <XAxis
                    dataKey="at"
                    tickLine={false}
                    axisLine={false}
                    tickFormatter={tick}
                    minTickGap={24}
                  />
                  <YAxis
                    width={32}
                    tickLine={false}
                    axisLine={false}
                    {...(group.percent ? { domain: [0, 100] } : {})}
                  />
                  <ChartTooltip
                    content={<ChartTooltipContent labelFormatter={label} />}
                  />
                  <ChartLegend content={<ChartLegendContent />} />
                  {series.map((name) => (
                    <Line
                      key={name}
                      dataKey={key(name)}
                      stroke={`var(--color-${key(name)})`}
                      strokeDasharray={name === "max" ? "4 3" : undefined}
                      dot={sparse}
                      isAnimationActive={false}
                    />
                  ))}
                </LineChart>
              </ChartContainer>
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
};

/**
 * A gauge name as a chart key: no dot, which recharts reads as a path, and
 * in the order the legend sorts them (`m01` < `m05` < `m15`).
 */
const key = (name: string) =>
  /^load\.\d+$/.test(name)
    ? `m${name.slice(5).padStart(2, "0")}`
    : name.replace(/\./g, "_");

const round = (value: number) => Math.round(value * 10) / 10;

/** A size for a person: `12.4 GB`, `512 MB`. */
const bytes = (value: number): string => {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let it = value;
  let unit = 0;
  while (it >= 1024 && unit < units.length - 1) {
    it /= 1024;
    unit++;
  }
  return `${it >= 10 || unit === 0 ? Math.round(it) : round(it)} ${units[unit]}`;
};

export default MachineMetricsChart;
