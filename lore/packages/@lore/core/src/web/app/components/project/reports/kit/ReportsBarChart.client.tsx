import {
  type ChartConfig,
  ChartContainer,
  ChartTooltip,
} from "@alepha/ui/chart";
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  LabelList,
  Line,
  XAxis,
  YAxis,
} from "recharts";

import ReportsChartTooltip from "./ReportsChartTooltip.tsx";
import { REPORTS_COLORS, type ReportsColor } from "./reportsColors.ts";

export interface ReportsBarChartProps {
  /**
   * What the chart shows, for a reader who does not see it.
   */
  label: string;
  /**
   * One entry per bar group: `x` under the axis, then one key per series.
   */
  data: Array<{ x: string } & Record<string, string | number | undefined>>;
  series: ReportsChartSeries[];
  /**
   * Stack the series instead of setting them side by side.
   */
  stacked?: boolean;
  /**
   * The key of the previous period's values, and its name: a dashed line over
   * time, a dash over each bar of a distribution.
   */
  before?: { key: string; label: string };
  /**
   * A distribution, or a short list of names: every bar wears its value, and
   * the axis shows every label.
   */
  categories?: boolean;
  format?: (value: number) => string;
  onPick?: (index: number) => void;
}

/**
 * The bars of a report (#Q5972): discrete counts, never a line, which would
 * draw readings between two days that nobody took.
 */
const ReportsBarChart = (props: ReportsBarChartProps) => {
  const { series, before } = props;
  const config: ChartConfig = Object.fromEntries([
    ...series.map((it) => [
      it.key,
      { label: it.label, ...REPORTS_COLORS[it.color] },
    ]),
    ...(before
      ? [[before.key, { label: before.label, ...REPORTS_COLORS.muted }]]
      : []),
  ]);
  const format = props.format ?? String;
  const last = series.length - 1;

  return (
    <div
      className="min-h-0 w-full flex-1 px-3.5 max-sm:min-h-44"
      role="img"
      aria-label={props.label}
    >
      <ChartContainer config={config} className="aspect-auto h-full w-full">
        <ComposedChart
          data={props.data}
          margin={{
            top: props.categories ? 16 : 8,
            right: 2,
            bottom: 0,
            left: 0,
          }}
          barGap={1.5}
          barCategoryGap={series.length > 1 && !props.stacked ? "13%" : "15%"}
        >
          <CartesianGrid vertical={false} />
          <XAxis
            dataKey="x"
            tickLine={false}
            axisLine={false}
            tickMargin={4}
            height={22}
            interval={props.categories ? 0 : "equidistantPreserveStart"}
            minTickGap={14}
          />
          <YAxis
            tickLine={false}
            axisLine={false}
            width="auto"
            allowDecimals={false}
            tickCount={5}
            tickFormatter={(value: number) => format(value)}
          />
          <ChartTooltip
            content={<ReportsChartTooltip config={config} format={format} />}
          />
          {series.map((it, index) => (
            <Bar
              key={it.key}
              dataKey={it.key}
              stackId={props.stacked ? "stack" : undefined}
              fill={`var(--color-${it.key})`}
              maxBarSize={props.categories ? 44 : 26}
              radius={!props.stacked || index === last ? [3, 3, 0, 0] : 0}
              isAnimationActive={false}
              className={props.onPick ? "cursor-pointer" : undefined}
              onClick={
                props.onPick ? (_entry, at) => props.onPick?.(at) : undefined
              }
            >
              {props.categories ? (
                <LabelList
                  dataKey={it.key}
                  position="top"
                  className="fill-foreground"
                  fontSize={11}
                  formatter={(value: unknown) =>
                    Number(value) ? format(Number(value)) : ""
                  }
                />
              ) : null}
            </Bar>
          ))}
          {before ? (
            <Line
              dataKey={before.key}
              stroke={props.categories ? "none" : `var(--color-${before.key})`}
              strokeWidth={1.5}
              strokeDasharray="4 3"
              strokeLinejoin="round"
              type="linear"
              isAnimationActive={false}
              activeDot={false}
              dot={
                props.categories
                  ? ({ key, cx, cy }) => (
                      <line
                        key={key}
                        x1={Number(cx) - 25}
                        x2={Number(cx) + 25}
                        y1={cy}
                        y2={cy}
                        stroke={`var(--color-${before.key})`}
                        strokeWidth={2}
                        strokeDasharray="4 3"
                      />
                    )
                  : false
              }
            />
          ) : null}
        </ComposedChart>
      </ChartContainer>
    </div>
  );
};

export interface ReportsChartSeries {
  key: string;
  label: string;
  color: ReportsColor;
}

export default ReportsBarChart;
