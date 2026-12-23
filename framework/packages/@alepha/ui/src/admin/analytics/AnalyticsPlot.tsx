import { useI18n } from "alepha/react/i18n";
import { type PointerEvent, useId, useRef, useState } from "react";

import { analyticsAxis } from "./analyticsAxis.ts";
import { analyticsHoles } from "./analyticsHoles.ts";
import type { AnalyticsMetric, AnalyticsSeries } from "./analyticsPageTypes.ts";
import { analyticsPath } from "./analyticsPath.ts";
import { AnalyticsPlotTable } from "./AnalyticsPlotTable.tsx";
import { AnalyticsPlotTooltip } from "./AnalyticsPlotTooltip.tsx";
import { useAnalyticsFormat } from "./useAnalyticsFormat.ts";
import { useElementWidth } from "./useElementWidth.ts";

const HEIGHT = 248;
const LEFT = 52;
const TOP = 8;
const BOTTOM = 24;

export interface AnalyticsPlotProps {
  /**
   * What is drawn, read out with the chart.
   */
  label: string;
  metric: Pick<AnalyticsMetric, "format" | "rate">;
  buckets: string[];
  /**
   * The bucket still filling, drawn lighter.
   */
  partial?: string;
  missing?: string[];
  /**
   * Drawn as lines, except a count alone, which is drawn as bars.
   */
  series: AnalyticsSeries[];
  /**
   * Draws a count alone as a line too.
   */
  lines?: boolean;
  /**
   * The period before, a grey line under the others.
   */
  previous?: AnalyticsSeries;
}

/**
 * One metric over time, drawn by hand: `@alepha/ui` loads a chart library
 * only for an app that draws charts of its own.
 *
 * Time runs left to right in either reading direction.
 */
export const AnalyticsPlot = (props: AnalyticsPlotProps) => {
  const { tr } = useI18n();
  const format = useAnalyticsFormat();
  const hatch = useId();
  const container = useRef<HTMLDivElement>(null);
  const width = useElementWidth(container, 800);
  const [hovered, setHovered] = useState<number | null>(null);

  const { buckets, metric, previous, series } = props;
  const bars = series.length === 1 && !metric.rate && !props.lines;
  const axis = analyticsAxis(
    metric,
    [...series, ...(previous ? [previous] : [])].flatMap((it) => it.values),
  );
  const slot = (width - LEFT) / Math.max(1, buckets.length);
  const inner = HEIGHT - TOP - BOTTOM;
  const floor = TOP + inner;
  const x = (index: number) => LEFT + slot * (index + 0.5);
  const y = (value: number) =>
    floor - ((value - axis.low) / (axis.high - axis.low)) * inner;
  const barWidth = Math.max(2, Math.min(44, slot - 2));
  const partial = props.partial ? buckets.indexOf(props.partial) : -1;
  const every = Math.max(
    1,
    Math.ceil(buckets.length / Math.max(2, Math.floor((width - LEFT) / 78))),
  );
  const holes = analyticsHoles(buckets, props.missing ?? []);

  const bar = (index: number, value: number) => {
    const top = Math.min(y(value), floor - 1);
    const radius = Math.min(4, barWidth / 2, floor - top);
    const left = x(index) - barWidth / 2;
    return [
      `M${left} ${floor}V${top + radius}`,
      `q0 ${-radius} ${radius} ${-radius}`,
      `h${barWidth - 2 * radius}`,
      `q${radius} 0 ${radius} ${radius}V${floor}z`,
    ].join("");
  };

  const follow = (event: PointerEvent<HTMLDivElement>) => {
    const { left } = event.currentTarget.getBoundingClientRect();
    const index = Math.floor((event.clientX - left - LEFT) / slot);
    setHovered(Math.max(0, Math.min(buckets.length - 1, index)));
  };
  const current =
    hovered !== null && hovered < buckets.length ? hovered : undefined;

  return (
    <div
      ref={container}
      dir="ltr"
      className="relative"
      style={{ height: HEIGHT }}
      onPointerMove={follow}
      onPointerDown={follow}
      onPointerLeave={() => setHovered(null)}
    >
      <svg
        aria-hidden
        viewBox={`0 0 ${width} ${HEIGHT}`}
        className="[&_text]:fill-muted-foreground block size-full overflow-visible [&_text]:text-[11px] [&_text]:tabular-nums"
      >
        <defs>
          <pattern
            id={hatch}
            width="7"
            height="7"
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(45)"
          >
            <rect width="7" height="7" fill="var(--muted)" opacity="0.45" />
            <line y2="7" stroke="var(--border)" strokeWidth="2" />
          </pattern>
        </defs>
        {axis.ticks.map((tick, index) => (
          <g key={tick}>
            <line
              x1={LEFT}
              x2={width}
              y1={y(tick)}
              y2={y(tick)}
              stroke="var(--border)"
              opacity={index === 0 ? 1 : 0.55}
            />
            <text x={LEFT - 8} y={y(tick) + 4} textAnchor="end">
              {format.compact(metric.format, tick)}
            </text>
          </g>
        ))}
        {holes.map((hole) => {
          const left = LEFT + slot * hole.from;
          const size = slot * (hole.to - hole.from + 1);
          const from = format.bucket(buckets[hole.from]);
          return (
            <g key={hole.from} data-testid="analytics-hole">
              <rect
                x={left}
                y={TOP}
                width={size}
                height={inner}
                fill={`url(#${hatch})`}
              />
              {size > 110 ? (
                <>
                  <text
                    x={left + size / 2}
                    y={TOP + inner / 2 - 3}
                    textAnchor="middle"
                    className="fill-foreground! font-semibold"
                  >
                    {tr("admin.analytics.noData", { default: "No data" })}
                  </text>
                  <text
                    x={left + size / 2}
                    y={TOP + inner / 2 + 13}
                    textAnchor="middle"
                  >
                    {hole.from === hole.to
                      ? from
                      : `${from} - ${format.bucket(buckets[hole.to])}`}
                  </text>
                </>
              ) : null}
            </g>
          );
        })}
        {current !== undefined ? (
          <rect
            x={LEFT + slot * current}
            y={TOP}
            width={slot}
            height={inner}
            fill="var(--foreground)"
            opacity="0.06"
          />
        ) : null}
        {bars
          ? series[0].values.map((value, index) =>
              value ? (
                <path
                  key={buckets[index]}
                  d={bar(index, value)}
                  fill={series[0].color}
                  opacity={index === partial ? 0.5 : 1}
                />
              ) : null,
            )
          : null}
        {previous ? (
          <path
            d={analyticsPath(previous.values, x, y)}
            fill="none"
            stroke={previous.color}
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ) : null}
        {bars
          ? null
          : series
              .toReversed()
              .map((it, index) => (
                <path
                  key={`${index}:${it.name}`}
                  d={analyticsPath(it.values, x, y)}
                  fill="none"
                  stroke={it.color}
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              ))}
        {current !== undefined && !bars
          ? series.map((it, index) => {
              const value = it.values[current] ?? null;
              return value === null ? null : (
                <circle
                  key={`${index}:${it.name}`}
                  cx={x(current)}
                  cy={y(value)}
                  r="4.5"
                  fill={it.color}
                  stroke="var(--card)"
                  strokeWidth="2"
                />
              );
            })
          : null}
        {buckets.map((bucket, index) =>
          index % every === 0 ? (
            <text key={bucket} x={x(index)} y={HEIGHT - 6} textAnchor="middle">
              {format.bucket(bucket)}
            </text>
          ) : null,
        )}
      </svg>
      {current !== undefined ? (
        <AnalyticsPlotTooltip
          bucket={buckets[current]}
          partial={current === partial}
          missing={props.missing?.includes(buckets[current]) ?? false}
          format={metric.format}
          index={current}
          series={previous ? [...series, previous] : series}
          // On the side with room for it, clear of the pointer.
          style={
            current < buckets.length / 2
              ? { left: x(current) + slot / 2 + 10 }
              : { right: width - x(current) + slot / 2 + 10 }
          }
        />
      ) : null}
      <AnalyticsPlotTable
        label={props.label}
        format={metric.format}
        buckets={buckets}
        series={previous ? [...series, previous] : series}
      />
    </div>
  );
};
