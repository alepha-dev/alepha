import {
  type ChartConfig,
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
} from "@alepha/ui/chart";
import { useMemo } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  Pie,
  PieChart,
  XAxis,
  YAxis,
} from "recharts";

import type { CardChartBlock as CardChartBlockData } from "../../../../schemas/cards/cardChartBlockSchema.ts";
import CardSourceLine from "./CardSourceLine.tsx";

export interface CardChartBlockProps {
  block: CardChartBlockData;
  /**
   * See `CardSourceLine`.
   */
  verified?: boolean;
}

/**
 * A card's line, bar or pie chart (#E249), drawn with `@alepha/ui/chart`
 * over recharts, as Lore's reports are: the theme's chart colours, a
 * tooltip, a legend when there are several series, and the source line
 * under it. A pie draws its first series, one slice per label.
 */
const CardChartBlock = (props: CardChartBlockProps) => {
  const block = props.block;
  const keys = block.series.map((_, index) => `s${index}`);
  const config = useMemo(
    () =>
      Object.fromEntries(
        block.kind === "pie"
          ? block.labels.map((label, index) => [
              `l${index}`,
              { label, color: `var(--chart-${(index % 5) + 1})` },
            ])
          : block.series.map((series, index) => [
              `s${index}`,
              {
                label: series.name,
                color: `var(--chart-${(index % 5) + 1})`,
              },
            ]),
      ) satisfies ChartConfig,
    [block],
  );
  const data = useMemo(
    () =>
      block.labels.map((label, index) => ({
        label,
        ...Object.fromEntries(
          block.series.map((series, s) => [`s${s}`, series.values[index] ?? 0]),
        ),
      })),
    [block],
  );
  const pie = useMemo(
    () =>
      block.labels.map((label, index) => ({
        key: `l${index}`,
        label,
        value: block.series[0]?.values[index] ?? 0,
      })),
    [block],
  );

  return (
    <figure data-testid="card-chart" data-kind={block.kind}>
      {block.title && (
        <figcaption className="text-foreground mb-1 text-xs font-medium">
          {block.title}
          {block.unit && (
            <span className="text-muted-foreground font-normal">
              {" "}
              ({block.unit})
            </span>
          )}
        </figcaption>
      )}
      <ChartContainer config={config} className="aspect-auto h-[220px] w-full">
        {block.kind === "pie" ? (
          <PieChart>
            <ChartTooltip content={<ChartTooltipContent nameKey="key" />} />
            <Pie data={pie} dataKey="value" nameKey="key" innerRadius="45%">
              {pie.map((it) => (
                <Cell key={it.key} fill={`var(--color-${it.key})`} />
              ))}
            </Pie>
            <ChartLegend content={<ChartLegendContent nameKey="key" />} />
          </PieChart>
        ) : block.kind === "bar" ? (
          <BarChart data={data}>
            <CartesianGrid vertical={false} />
            <XAxis dataKey="label" tickLine={false} axisLine={false} />
            <YAxis tickLine={false} axisLine={false} width={36} />
            <ChartTooltip content={<ChartTooltipContent />} />
            {keys.length > 1 && (
              <ChartLegend content={<ChartLegendContent />} />
            )}
            {keys.map((key) => (
              <Bar
                key={key}
                dataKey={key}
                fill={`var(--color-${key})`}
                radius={3}
              />
            ))}
          </BarChart>
        ) : (
          <LineChart data={data}>
            <CartesianGrid vertical={false} />
            <XAxis dataKey="label" tickLine={false} axisLine={false} />
            <YAxis tickLine={false} axisLine={false} width={36} />
            <ChartTooltip content={<ChartTooltipContent />} />
            {keys.length > 1 && (
              <ChartLegend content={<ChartLegendContent />} />
            )}
            {keys.map((key) => (
              <Line
                key={key}
                type="monotone"
                dataKey={key}
                stroke={`var(--color-${key})`}
                strokeWidth={2}
                dot={block.labels.length <= 31}
              />
            ))}
          </LineChart>
        )}
      </ChartContainer>
      <CardSourceLine source={block.source} verified={props.verified} />
    </figure>
  );
};

export default CardChartBlock;
