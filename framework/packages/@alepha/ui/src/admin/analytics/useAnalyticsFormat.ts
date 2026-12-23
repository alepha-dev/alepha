import { useI18n } from "alepha/react/i18n";

import type { AnalyticsMetric, AnalyticsRange } from "./analyticsPageTypes.ts";

type Format = AnalyticsMetric["format"];

export interface AnalyticsFormat {
  /**
   * A figure in full: `12,480`, `99.2%`, `214 ms`.
   */
  figure: (format: Format, value: number) => string;
  /**
   * A figure for an axis or a narrow column: `12.5K`.
   */
  compact: (format: Format, value: number) => string;
  /**
   * A signed change: points for a percentage, a percentage otherwise.
   */
  change: (format: Format, value: number) => string;
  /**
   * The name of a bucket. `long` adds the weekday, or the zone of an hour.
   */
  bucket: (key: string, long?: boolean) => string;
  range: (range: AnalyticsRange) => string;
}

export const useAnalyticsFormat = (): AnalyticsFormat => {
  const { l, tr } = useI18n();

  const percent = (value: number, digits: number) => {
    // 99.97% is not 100%.
    const shown = value < 1 && value > 0.999 ? 0.999 : value;
    return l(shown, {
      number: { style: "percent", maximumFractionDigits: digits },
    });
  };

  const duration = (value: number, compact: boolean) =>
    l(value >= 10_000 ? value / 1000 : value, {
      number: {
        style: "unit",
        unit: value >= 10_000 ? "second" : "millisecond",
        maximumFractionDigits:
          value >= 10_000 || (compact && value < 10) ? 1 : 0,
      },
    });

  const figure = (format: Format, value: number) => {
    if (format === "percent") return percent(value, 1);
    if (format === "ms") return duration(value, false);
    const size = Math.abs(value);
    return l(value, {
      number: { maximumFractionDigits: size >= 100 ? 0 : size >= 1 ? 1 : 2 },
    });
  };

  const compact = (format: Format, value: number) => {
    if (format === "percent") return percent(value, 2);
    if (format === "ms") return duration(value, true);
    return l(value, {
      number: { notation: "compact", maximumFractionDigits: 1 },
    });
  };

  const change = (format: Format, value: number) => {
    if (format === "percent") {
      return tr("admin.analytics.points", {
        default: "$1 pts",
        args: [
          l(value * 100, {
            number: { signDisplay: "exceptZero", maximumFractionDigits: 1 },
          }),
        ],
      });
    }
    return l(value, {
      number: {
        style: "percent",
        signDisplay: "exceptZero",
        maximumFractionDigits: Math.abs(value) < 0.1 ? 1 : 0,
      },
    });
  };

  const bucket = (key: string, long?: boolean) => {
    const [day, hour] = key.split("T");
    if (hour) return long ? `${hour}:00 UTC` : `${hour}:00`;
    return l(`${day}T00:00:00.000Z`, {
      date: {
        timeZone: "UTC",
        month: "short",
        day: "numeric",
        weekday: long ? "short" : undefined,
      },
    });
  };

  const range = (value: AnalyticsRange) =>
    value === "today"
      ? tr("admin.analytics.today", { default: "Today" })
      : tr("admin.analytics.days", {
          default: "$1 days",
          args: [l(Number.parseInt(value, 10))],
        });

  return { figure, compact, change, bucket, range };
};
