import { Card, CardContent } from "@alepha/ui";
import {
  type ChartConfig,
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from "@alepha/ui/chart";
import type { z } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { useInject } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts";

import type { I18n } from "../../services/I18n.ts";
import type { machineStatsRangeSchema } from "./machineStatsRangeSchema.ts";
import { useMachine } from "./useMachine.ts";

export interface MachineMetricsChartProps {
  range: z.Infer<typeof machineStatsRangeSchema>;
}

/**
 * The machine's gauges over a range, one point per stats frame: CPU,
 * memory and disk as percents, and the load on its own chart, since it is
 * not one.
 */
const MachineMetricsChart = (props: MachineMetricsChartProps) => {
  const { tr } = useI18n<I18n, "en">();
  const dateTime = useInject(DateTimeProvider);
  const { machine } = useMachine();
  if (!machine) {
    return null;
  }
  const since =
    props.range === "hour" ? dateTime.nowMillis() - 3_600_000 : undefined;
  const points = machine.stats
    .filter((it) => since === undefined || Date.parse(it.at) >= since)
    .map((it) => ({
      at: it.at,
      cpu: it.gauges["cpu.percent"],
      memory: it.gauges["memory.percent"],
      disk: it.gauges["disk.percent"],
      load: it.gauges["load.1"],
    }));
  const config = {
    cpu: { label: tr("machine.chart.title.cpu"), color: "var(--chart-1)" },
    memory: {
      label: tr("machine.chart.title.memory"),
      color: "var(--chart-2)",
    },
    disk: { label: tr("machine.chart.title.disk"), color: "var(--chart-3)" },
    load: { label: tr("machine.chart.title.load"), color: "var(--chart-4)" },
  } satisfies ChartConfig;
  const tick = (at: string) => dateTime.of(at).format("HH:mm");
  return (
    <Card>
      <CardContent className="flex flex-col gap-3">
        <h3 className="text-sm font-semibold" data-testid="machine-stats-title">
          {tr(`machine.chart.title.${props.range}`)}
        </h3>
        {points.length === 0 ? (
          <p className="text-muted-foreground py-6 text-sm">
            {tr("machine.chart.empty")}
          </p>
        ) : (
          <>
            <ChartContainer config={config} className="h-56 w-full">
              <LineChart data={points}>
                <CartesianGrid vertical={false} />
                <XAxis
                  dataKey="at"
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={tick}
                />
                <YAxis domain={[0, 100]} tickLine={false} axisLine={false} />
                <ChartTooltip content={<ChartTooltipContent />} />
                <Line dataKey="cpu" stroke="var(--color-cpu)" dot={false} />
                <Line
                  dataKey="memory"
                  stroke="var(--color-memory)"
                  dot={false}
                />
                <Line
                  dataKey="disk"
                  stroke="var(--color-disk)"
                  dot={false}
                  connectNulls
                />
              </LineChart>
            </ChartContainer>
            <ChartContainer config={config} className="h-32 w-full">
              <LineChart data={points}>
                <CartesianGrid vertical={false} />
                <XAxis
                  dataKey="at"
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={tick}
                />
                <YAxis tickLine={false} axisLine={false} />
                <ChartTooltip content={<ChartTooltipContent />} />
                <Line dataKey="load" stroke="var(--color-load)" dot={false} />
              </LineChart>
            </ChartContainer>
          </>
        )}
      </CardContent>
    </Card>
  );
};

export default MachineMetricsChart;
