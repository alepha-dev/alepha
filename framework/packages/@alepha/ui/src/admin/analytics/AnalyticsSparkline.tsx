import { cn } from "../../core/utils.ts";
import type { AnalyticsMetric } from "./analyticsPageTypes.ts";
import { analyticsPath } from "./analyticsPath.ts";

export interface AnalyticsSparklineProps {
  metric: Pick<AnalyticsMetric, "format">;
  values: (number | null)[];
  /**
   * Sets the size.
   */
  className?: string;
}

/**
 * The shape of a metric over the period: a line with no axis, hidden from
 * assistive technology, which reads the figure beside it.
 */
export const AnalyticsSparkline = (props: AnalyticsSparklineProps) => {
  const known = props.values.filter((it) => it !== null);
  const highest = Math.max(0, ...known);
  const lowest = Math.min(0, ...known);
  const high =
    props.metric.format === "percent" && highest > 0.5 && highest <= 1
      ? 1
      : highest;
  const count = props.values.length;
  const path = analyticsPath(
    props.values,
    (index) => (count > 1 ? (index / (count - 1)) * 100 : 50),
    (value) => 96 - ((value - lowest) / (high - lowest || 1)) * 92,
  );
  return (
    <svg
      aria-hidden
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
      className={cn("block overflow-visible", props.className)}
    >
      <path
        d={path}
        fill="none"
        stroke="var(--series-1)"
        strokeWidth={1.75}
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
};
