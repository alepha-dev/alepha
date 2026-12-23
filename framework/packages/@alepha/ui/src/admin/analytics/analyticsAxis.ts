import type { AnalyticsMetric } from "./analyticsPageTypes.ts";

export interface AnalyticsAxis {
  low: number;
  high: number;
  /**
   * Lowest first, both ends included.
   */
  ticks: number[];
}

/**
 * The next round number at or above `value`: 1, 2, 2.5 or 5 times a power of
 * ten.
 */
const roundUp = (value: number): number => {
  const power = 10 ** Math.floor(Math.log10(value));
  const factor = [1, 2, 2.5, 5].find((it) => value <= it * power + 1e-12);
  return (factor ?? 10) * power;
};

/**
 * A scale of about four round steps over the values.
 *
 * Counts start at zero and step by whole numbers. A percentage near its top
 * is read against 100%, from the closest of 0, 50, 80 or 95: an uptime of
 * 99.2% is a flat line on a scale that starts at zero.
 */
export const analyticsAxis = (
  metric: Pick<AnalyticsMetric, "format" | "rate">,
  values: (number | null)[],
): AnalyticsAxis => {
  const known = values.filter((it) => it !== null);
  const highest = Math.max(0, ...known);
  const lowest = known.length > 0 ? Math.min(...known) : 0;
  const whole = metric.format === "percent" && highest > 0.5 && highest <= 1;
  let low = 0;
  let step: number;
  if (whole) {
    low = [0.95, 0.8, 0.5].find((it) => lowest > it) ?? 0;
    step = (1 - low) / (low === 0 || low === 0.8 ? 4 : 5);
  } else {
    // Below zero too: a gauge may measure a temperature.
    if (lowest < 0) low = -roundUp(-lowest);
    step = roundUp((highest - low || 1) / 4);
    if (metric.format === "number" && !metric.rate && step < 5) {
      step = Math.max(1, Math.ceil(step));
    }
  }
  const high = whole
    ? 1
    : low + Math.max(1, Math.ceil((highest - low) / step - 1e-9)) * step;
  const count = Math.round((high - low) / step);
  const ticks = Array.from(
    { length: count + 1 },
    (_, index) => low + ((high - low) * index) / count,
  );
  return { low, high, ticks };
};
