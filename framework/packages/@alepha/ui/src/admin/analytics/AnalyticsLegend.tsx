import type { AnalyticsSeries } from "./analyticsPageTypes.ts";

export interface AnalyticsLegendProps {
  series: Pick<AnalyticsSeries, "name" | "color">[];
  /**
   * Draws the first mark as the bars it names.
   */
  bars?: boolean;
}

export const AnalyticsLegend = (props: AnalyticsLegendProps) => (
  <div className="text-muted-foreground flex min-w-0 flex-wrap gap-x-3.5 gap-y-1 text-xs font-normal">
    {props.series.map((it, index) => (
      <span
        // Two values may carry the same name.
        key={`${index}:${it.name}`}
        className="flex min-w-0 items-center gap-1.5"
      >
        <span
          aria-hidden
          className={
            props.bars && index === 0
              ? "size-2.5 flex-none rounded-[3px]"
              : "h-0.5 w-3.5 flex-none rounded-full"
          }
          style={{ background: it.color }}
        />
        <span className="truncate">{it.name}</span>
      </span>
    ))}
  </div>
);
