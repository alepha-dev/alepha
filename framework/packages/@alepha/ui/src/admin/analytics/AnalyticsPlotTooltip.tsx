import { useI18n } from "alepha/react/i18n";
import type { CSSProperties } from "react";

import type { AnalyticsMetric, AnalyticsSeries } from "./analyticsPageTypes.ts";
import { useAnalyticsFormat } from "./useAnalyticsFormat.ts";

export interface AnalyticsPlotTooltipProps {
  bucket: string;
  index: number;
  partial: boolean;
  missing: boolean;
  format: AnalyticsMetric["format"];
  series: AnalyticsSeries[];
  /**
   * Where it stands across the chart.
   */
  style: CSSProperties;
}

export const AnalyticsPlotTooltip = (props: AnalyticsPlotTooltipProps) => {
  const { tr } = useI18n();
  const format = useAnalyticsFormat();
  const rows = props.series.flatMap((it) => {
    const value = it.values[props.index] ?? null;
    return value === null ? [] : [{ ...it, value }];
  });
  const name = format.bucket(props.bucket, true);

  return (
    <div
      aria-hidden
      data-testid="analytics-tooltip"
      className="bg-popover text-popover-foreground pointer-events-none absolute top-2 z-10 max-w-72 min-w-32 rounded-lg border px-2.5 py-2 text-xs shadow-lg"
      style={props.style}
    >
      <div className="text-muted-foreground mb-1 font-medium">
        {props.partial
          ? tr("admin.analytics.soFar", { default: "$1 so far", args: [name] })
          : name}
      </div>
      {rows.length === 0 || props.missing ? (
        <div>
          {props.missing
            ? tr("admin.analytics.noData", { default: "No data" })
            : tr("admin.analytics.nothingYet", { default: "Nothing yet" })}
        </div>
      ) : (
        rows.map((row, index) => (
          <div
            key={`${index}:${row.name}`}
            className="flex items-center gap-2 leading-5"
          >
            {props.series.length > 1 ? (
              <span
                className="size-2 flex-none rounded-[2px]"
                style={{ background: row.color }}
              />
            ) : null}
            <span className="min-w-0 flex-1 truncate">{row.name}</span>
            <span className="ps-2 font-semibold tabular-nums">
              {format.figure(props.format, row.value)}
            </span>
          </div>
        ))
      )}
    </div>
  );
};
