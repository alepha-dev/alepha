import type { ChartConfig } from "@alepha/ui/chart";

export interface ReportsChartTooltipProps {
  config: ChartConfig;
  format: (value: number) => string;
  /**
   * Recharts' own, handed over as it clones this into its tooltip.
   */
  active?: boolean;
  label?: string | number;
  payload?: ReadonlyArray<{ dataKey?: unknown; value?: unknown }>;
}

/**
 * What a chart says under the pointer: the kit's `ChartTooltipContent`, whose
 * numbers are written as the axis writes them (a duration, a token count).
 */
const ReportsChartTooltip = (props: ReportsChartTooltipProps) => {
  if (!props.active || !props.payload?.length) {
    return null;
  }

  return (
    <div className="border-border/50 bg-background grid min-w-32 items-start gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs shadow-xl">
      <div className="font-medium">{props.label}</div>
      <div className="grid gap-1.5">
        {props.payload.map((item) => {
          const key = String(item.dataKey);
          return (
            <div key={key} className="flex w-full items-center gap-2">
              <span
                aria-hidden
                className="size-2.5 shrink-0 rounded-[2px]"
                style={{ backgroundColor: `var(--color-${key})` }}
              />
              <span className="text-muted-foreground flex-1">
                {props.config[key]?.label}
              </span>
              <span className="text-foreground font-mono font-medium tabular-nums">
                {item.value === undefined || item.value === null
                  ? "-"
                  : props.format(Number(item.value))}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
};

export default ReportsChartTooltip;
