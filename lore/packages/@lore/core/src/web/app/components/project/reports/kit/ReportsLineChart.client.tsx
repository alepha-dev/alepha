import {
  type ChartConfig,
  ChartContainer,
  ChartTooltip,
} from "@alepha/ui/chart";
import { CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts";

import type { ReportsChartSeries } from "./ReportsBarChart.client.tsx";
import ReportsChartTooltip from "./ReportsChartTooltip.tsx";
import { REPORTS_COLORS } from "./reportsColors.ts";

export interface ReportsLineChartProps {
  /**
   * What the chart shows, for a reader who does not see it.
   */
  label: string;
  data: Array<{ x: string } & Record<string, string | number | undefined>>;
  series: ReportsChartSeries[];
  /**
   * Fit the axis to the readings rather than start it at zero: a coverage
   * moves by half a point, and a full axis draws that flat.
   */
  zoom?: boolean;
  /**
   * Break the line where a point has no value, rather than join its
   * neighbours: for a measure some runs do not take.
   */
  gaps?: boolean;
  /**
   * How many readings the axis names. 5 when absent.
   */
  ticks?: number;
  format?: (value: number) => string;
}

/**
 * The lines of a report (#Q5972): a level that exists between two readings, a
 * coverage or a running total.
 */
const ReportsLineChart = (props: ReportsLineChartProps) => {
  const config: ChartConfig = Object.fromEntries(
    props.series.map((it) => [
      it.key,
      { label: it.label, ...REPORTS_COLORS[it.color] },
    ]),
  );
  const format = props.format ?? String;

  return (
    <div
      className="min-h-0 w-full flex-1 px-3.5 max-sm:min-h-44"
      role="img"
      aria-label={props.label}
    >
      <ChartContainer config={config} className="aspect-auto h-full w-full">
        <LineChart
          data={props.data}
          margin={{ top: 8, right: 8, bottom: 0, left: 4 }}
        >
          <CartesianGrid vertical={false} />
          <XAxis
            dataKey="x"
            tickLine={false}
            axisLine={false}
            tickMargin={4}
            height={22}
            interval="equidistantPreserveStart"
            minTickGap={14}
          />
          <YAxis
            tickLine={false}
            axisLine={false}
            width="auto"
            tickCount={props.ticks ?? 5}
            domain={props.zoom ? ["auto", "auto"] : [0, "auto"]}
            tickFormatter={(value: number) => format(value)}
          />
          <ChartTooltip
            content={<ReportsChartTooltip config={config} format={format} />}
          />
          {props.series.map((it) => (
            <Line
              key={it.key}
              dataKey={it.key}
              type="linear"
              stroke={`var(--color-${it.key})`}
              strokeWidth={2}
              strokeLinejoin="round"
              // A reading between two gaps has no line: the cap draws it a dot.
              strokeLinecap="round"
              dot={false}
              connectNulls={!props.gaps}
              isAnimationActive={false}
            />
          ))}
        </LineChart>
      </ChartContainer>
    </div>
  );
};

export default ReportsLineChart;
