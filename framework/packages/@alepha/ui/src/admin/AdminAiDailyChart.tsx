import * as React from "react";

void React;

import type { AiUsage } from "alepha/api/ai";
import { useI18n } from "alepha/react/i18n";

export interface AdminAiDailyChartProps {
  /**
   * `YYYY-MM`: every day of it gets a column, a day with no call an empty one.
   */
  month: string;
  days: AiUsage["byDay"];
}

/**
 * Tokens per day over the month, input and output stacked, drawn with plain
 * boxes rather than a chart library: `@alepha/ui` loads recharts only for an
 * app that draws charts of its own, and a month of bars needs none.
 */
export const AdminAiDailyChart = (props: AdminAiDailyChartProps) => {
  const { tr, l } = useI18n();
  const [year, month] = props.month.split("-").map(Number) as [number, number];
  const count = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const byDay = new Map(props.days.map((d) => [d.day.slice(0, 10), d]));
  const columns = Array.from({ length: count }, (_, i) => {
    const day = `${props.month}-${String(i + 1).padStart(2, "0")}`;
    const row = byDay.get(day);
    return {
      day,
      label: i + 1,
      input: row?.inputTokens ?? 0,
      output: row?.outputTokens ?? 0,
    };
  });
  const max = Math.max(1, ...columns.map((c) => c.input + c.output));

  return (
    <div className="bg-card flex flex-col gap-2 rounded-md border px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        <span className="text-sm font-medium">
          {tr("admin.ai.perDay", { default: "Tokens per day" })}
        </span>
        <span className="text-muted-foreground flex items-center gap-1.5">
          <span className="bg-primary inline-block size-2.5 rounded-sm" />
          {tr("admin.ai.colInput", { default: "Input" })}
        </span>
        <span className="text-muted-foreground flex items-center gap-1.5">
          <span className="bg-primary/40 inline-block size-2.5 rounded-sm" />
          {tr("admin.ai.colOutput", { default: "Output" })}
        </span>
      </div>
      {/* `dir="ltr"`: days run left to right in either reading direction. */}
      <div dir="ltr" className="flex h-40 items-end gap-px">
        {columns.map((column) => {
          const label = tr("admin.ai.dayBar", {
            default: `${column.day}: ${l(column.input)} input, ${l(column.output)} output`,
            args: [column.day, l(column.input), l(column.output)],
          });
          return (
            <div
              key={column.day}
              role="img"
              aria-label={label}
              title={label}
              className="flex h-full min-w-0 flex-1 flex-col justify-end"
            >
              <div
                className="bg-primary/40 rounded-t-[2px]"
                style={{ height: `${(column.output / max) * 100}%` }}
              />
              <div
                className="bg-primary"
                style={{ height: `${(column.input / max) * 100}%` }}
              />
            </div>
          );
        })}
      </div>
      <div
        dir="ltr"
        className="text-muted-foreground flex gap-px text-[10px] tabular-nums"
        aria-hidden
      >
        {columns.map((column) => (
          <span key={column.day} className="min-w-0 flex-1 text-center">
            {column.label === 1 || column.label % 5 === 0 ? column.label : ""}
          </span>
        ))}
      </div>
    </div>
  );
};
