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
import { AnalyticsAlertBadge } from "./AnalyticsAlertBadge.tsx";
import { AnalyticsMessage } from "./AnalyticsMessage.tsx";
import { AnalyticsMeter } from "./AnalyticsMeter.tsx";
import type {
  AnalyticsDimension,
  AnalyticsFilter,
  AnalyticsFilters,
  AnalyticsTopic,
} from "./analyticsPageTypes.ts";
import { AnalyticsPanel } from "./AnalyticsPanel.tsx";
import { AnalyticsSparkline } from "./AnalyticsSparkline.tsx";
import { useAnalyticsFormat } from "./useAnalyticsFormat.ts";
import { useAnalyticsLabels } from "./useAnalyticsLabels.ts";

export interface AnalyticsValuesTableProps {
  topic: AnalyticsTopic;
  dimension: AnalyticsDimension;
  filters: AnalyticsFilters;
  list: AdminAnalyticsViewResult["lists"][number];
  alert?: AdminAnalyticsViewResult["alert"];
  onFilter: (by: string, filter: AnalyticsFilter) => void;
}

/**
 * Every metric of each value of a dimension, for one whose values are read
 * side by side: a monitor, a machine.
 */
export const AnalyticsValuesTable = (props: AnalyticsValuesTableProps) => {
  const { tr } = useI18n();
  const format = useAnalyticsFormat();
  const labels = useAnalyticsLabels();
  const { dimension, list, topic } = props;
  const first = topic.view.metrics[0];
  const watched = topic.view.alert?.by === dimension.key;
  // A state column only for an alert that names the state of a value with
  // nothing wrong. Without one, the badge sits beside the name.
  const states = watched && labels.alertState(topic, false) !== undefined;
  const noData = tr("admin.analytics.noData", { default: "No data" });
  const head =
    "text-muted-foreground h-8 px-3.5 text-end text-xs first:text-start";
  const cell = "h-10 px-3.5 py-0 text-end tabular-nums first:text-start";

  return (
    <AnalyticsPanel
      title={labels.dimension(topic, dimension)}
      className="overflow-hidden px-0 pb-0 [&>div:first-child]:px-3.5"
    >
      {list.rows.length === 0 ? (
        <AnalyticsMessage>
          {tr("admin.analytics.nothing", { default: "Nothing recorded" })}
        </AnalyticsMessage>
      ) : (
        <Table className="text-[13px]">
          <TableHeader className="border-t">
            <TableRow className="hover:bg-transparent">
              <TableHead className={head}>
                {tr("admin.analytics.name", { default: "Name" })}
              </TableHead>
              {states ? (
                <TableHead className={head}>
                  {tr("admin.analytics.now", { default: "Now" })}
                </TableHead>
              ) : null}
              {topic.view.metrics.map((metric) => (
                <TableHead key={metric.key} className={head}>
                  {labels.metric(topic, metric)}
                </TableHead>
              ))}
              <TableHead className={cn(head, "w-[200px]")}>
                {tr("admin.analytics.trendOf", {
                  default: "$1 trend",
                  args: [labels.metric(topic, first)],
                })}
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.rows.map((row) => {
              const label = labels.value(topic, dimension.key, row);
              const key = row.key;
              const selected = props.filters[dimension.key]?.key === key;
              const state = watched
                ? props.alert?.values.find((it) => it.key === key)
                : undefined;
              const firing = state?.firing ? (
                <AnalyticsAlertBadge firing>
                  {labels.alertState(topic, true)}
                </AnalyticsAlertBadge>
              ) : null;
              const select = () => {
                if (key !== null) props.onFilter(dimension.key, { key, label });
              };
              return (
                <TableRow
                  key={String(key)}
                  onClick={select}
                  data-state={selected ? "selected" : undefined}
                  className="cursor-pointer"
                >
                  <TableCell className={cell}>
                    <span className="flex items-center gap-2">
                      <button
                        type="button"
                        aria-pressed={selected}
                        // The row takes the click.
                        className="focus-visible:ring-ring/60 max-w-72 cursor-pointer truncate rounded-sm outline-none focus-visible:ring-2"
                      >
                        {label}
                      </button>
                      {states ? null : firing}
                    </span>
                  </TableCell>
                  {states ? (
                    <TableCell className={cell}>
                      {firing ??
                        (state && state.value !== null ? (
                          <AnalyticsAlertBadge firing={false}>
                            {labels.alertState(topic, false)}
                          </AnalyticsAlertBadge>
                        ) : (
                          <span className="text-muted-foreground">
                            {noData}
                          </span>
                        ))}
                    </TableCell>
                  ) : null}
                  {topic.view.metrics.map((metric) => {
                    const value =
                      metric.key === list.metric
                        ? row.value
                        : (row.values?.[metric.key] ?? null);
                    return (
                      <TableCell key={metric.key} className={cell}>
                        {value === null ? (
                          <span className="text-muted-foreground">
                            {noData}
                          </span>
                        ) : metric.format === "percent" &&
                          metric.rank === "highest" ? (
                          <AnalyticsMeter value={value}>
                            {format.figure(metric.format, value)}
                          </AnalyticsMeter>
                        ) : (
                          format.figure(metric.format, value)
                        )}
                      </TableCell>
                    );
                  })}
                  <TableCell className={cell}>
                    <AnalyticsSparkline
                      metric={first}
                      values={row.trend ?? []}
                      className="ms-auto h-6 w-[170px]"
                    />
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
    </AnalyticsPanel>
  );
};
