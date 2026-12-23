import type { AdminAnalyticsViewResult } from "alepha/api/analytics";
import { useI18n } from "alepha/react/i18n";

import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../../core/Table.tsx";
import { cn } from "../../core/utils.ts";
import type {
  AnalyticsDimension,
  AnalyticsFilter,
  AnalyticsMetric,
  AnalyticsTopic,
} from "./analyticsPageTypes.ts";
import { AnalyticsSparkline } from "./AnalyticsSparkline.tsx";
import { useAnalyticsFormat } from "./useAnalyticsFormat.ts";
import { useAnalyticsLabels } from "./useAnalyticsLabels.ts";

export interface AnalyticsAnswerTableProps {
  topic: AnalyticsTopic;
  metric: AnalyticsMetric;
  dimension: AnalyticsDimension;
  list: AdminAnalyticsViewResult["lists"][number];
  /**
   * The colours of the first rows, those the chart draws.
   */
  colors: string[];
  /**
   * The value filtered on.
   */
  selected?: string | number;
  onFilter?: (by: string, filter: AnalyticsFilter) => void;
}

export const AnalyticsAnswerTable = (props: AnalyticsAnswerTableProps) => {
  const { tr, l } = useI18n();
  const format = useAnalyticsFormat();
  const labels = useAnalyticsLabels();
  const { dimension, list, metric, onFilter, topic } = props;
  const total = list.total;
  const head =
    "text-muted-foreground h-8 px-3.5 text-end text-xs first:text-start";
  const cell = "h-10 px-3.5 py-0 text-end tabular-nums first:text-start";

  return (
    <section
      aria-label={labels.dimension(topic, dimension)}
      className="bg-card min-w-0 overflow-hidden rounded-xl border"
    >
      <Table className="text-[13px]">
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead className={head}>
              {labels.dimension(topic, dimension)}
            </TableHead>
            <TableHead className={head}>
              {labels.metric(topic, metric)}
            </TableHead>
            {total === undefined ? null : (
              <TableHead className={head}>
                {tr("admin.analytics.share", { default: "Share" })}
              </TableHead>
            )}
            <TableHead className={cn(head, "w-[200px]")}>
              {tr("admin.analytics.trend", { default: "Trend" })}
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {list.rows.map((row, index) => {
            const label = labels.value(topic, dimension.key, row);
            const key = row.key;
            const pick =
              onFilter && key !== null
                ? () => onFilter(dimension.key, { key, label })
                : undefined;
            const color = props.colors[index];
            return (
              <TableRow
                key={String(key)}
                onClick={pick}
                className={pick ? "cursor-pointer" : undefined}
              >
                <TableCell className={cell}>
                  <span className="flex items-center gap-2.5">
                    <span
                      aria-hidden
                      className="size-2 flex-none rounded-[2px]"
                      style={color ? { background: color } : undefined}
                    />
                    {pick ? (
                      <button
                        type="button"
                        aria-pressed={props.selected === key}
                        title={label}
                        // The row takes the click.
                        className="focus-visible:ring-ring/60 max-w-96 cursor-pointer truncate rounded-sm outline-none focus-visible:ring-2"
                      >
                        {label}
                      </button>
                    ) : (
                      <span title={label} className="max-w-96 truncate">
                        {label}
                      </span>
                    )}
                  </span>
                </TableCell>
                <TableCell className={cell}>
                  {row.value === null
                    ? tr("admin.analytics.noData", { default: "No data" })
                    : format.figure(metric.format, row.value)}
                </TableCell>
                {total === undefined ? null : (
                  <TableCell className={cell}>
                    {total > 0 && row.value !== null
                      ? l(row.value / total, {
                          number: {
                            style: "percent",
                            maximumFractionDigits: 1,
                          },
                        })
                      : null}
                  </TableCell>
                )}
                <TableCell className={cell}>
                  <AnalyticsSparkline
                    metric={metric}
                    values={row.trend ?? []}
                    className="ms-auto h-6 w-[170px]"
                  />
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </section>
  );
};
