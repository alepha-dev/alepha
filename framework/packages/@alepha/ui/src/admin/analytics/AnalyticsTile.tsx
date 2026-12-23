import { useI18n } from "alepha/react/i18n";

import { Skeleton } from "../../core/Skeleton.tsx";
import { cn } from "../../core/utils.ts";
import { AnalyticsChange } from "./AnalyticsChange.tsx";
import type { AnalyticsMetric, AnalyticsRange } from "./analyticsPageTypes.ts";
import { useAnalyticsFormat } from "./useAnalyticsFormat.ts";

export interface AnalyticsTileProps {
  label: string;
  metric: AnalyticsMetric;
  range: AnalyticsRange;
  /**
   * Absent while it loads.
   */
  figure?: { value: number | null; change: number | null };
  /**
   * Whether the chart below draws this metric.
   */
  selected: boolean;
  onSelect: () => void;
}

/**
 * One figure of a dataset's page, and the button that charts it.
 */
export const AnalyticsTile = (props: AnalyticsTileProps) => {
  const { tr } = useI18n();
  const format = useAnalyticsFormat();
  const { figure, metric } = props;
  return (
    <button
      type="button"
      aria-pressed={props.selected}
      onClick={props.onSelect}
      className={cn(
        "bg-card focus-visible:ring-ring/50 min-w-0 cursor-pointer rounded-xl border p-3.5 text-start outline-none focus-visible:ring-[3px]",
        props.selected
          ? "border-primary ring-primary ring-[0.5px]"
          : "hover:border-foreground/30",
      )}
    >
      <span className="flex h-5 items-center gap-2">
        <span
          className={cn(
            "min-w-0 flex-1 truncate text-[13px] font-medium",
            !props.selected && "text-muted-foreground",
          )}
        >
          {props.label}
        </span>
        {figure ? (
          <AnalyticsChange
            format={metric.format}
            value={figure.change}
            range={props.range}
          />
        ) : null}
      </span>
      {figure ? (
        <span className="mt-1.5 block truncate text-[28px] leading-[1.1] font-semibold tracking-tight tabular-nums">
          {figure.value === null
            ? tr("admin.analytics.noData", { default: "No data" })
            : format.figure(metric.format, figure.value)}
        </span>
      ) : (
        <Skeleton className="mt-1.5 h-[31px] w-24" />
      )}
    </button>
  );
};
