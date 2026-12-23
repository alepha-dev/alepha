import type { AdminAnalyticsViewResult } from "alepha/api/analytics";
import { useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";

import { Skeleton } from "../../core/Skeleton.tsx";
import { cn } from "../../core/utils.ts";
import { AnalyticsFilterChips } from "./AnalyticsFilterChips.tsx";
import { analyticsWhere, toggleAnalyticsFilter } from "./analyticsFilters.ts";
import { AnalyticsLegend } from "./AnalyticsLegend.tsx";
import { AnalyticsMessage } from "./AnalyticsMessage.tsx";
import type {
  AnalyticsFilters,
  AnalyticsRange,
  AnalyticsSeries,
  AnalyticsTopic,
} from "./analyticsPageTypes.ts";
import { AnalyticsPanel } from "./AnalyticsPanel.tsx";
import { AnalyticsPlot } from "./AnalyticsPlot.tsx";
import { AnalyticsRankedList } from "./AnalyticsRankedList.tsx";
import { AnalyticsTile } from "./AnalyticsTile.tsx";
import type { AnalyticsTransport } from "./analyticsTypes.ts";
import { AnalyticsValuesTable } from "./AnalyticsValuesTable.tsx";
import { useAnalyticsLabels } from "./useAnalyticsLabels.ts";

export interface AnalyticsTopicViewProps {
  topic: AnalyticsTopic;
  range: AnalyticsRange;
  transport: AnalyticsTransport;
  /**
   * The metric charted, by key. An unknown one is the first.
   */
  metric?: string;
  onMetric: (metric: string) => void;
  filters: AnalyticsFilters;
  onFilters: (filters: AnalyticsFilters) => void;
}

/**
 * The page of one dataset: every figure, one of them over time, then who
 * and what is behind it. A click on any value keeps it alone.
 */
export const AnalyticsTopicView = (props: AnalyticsTopicViewProps) => {
  const { tr } = useI18n();
  const labels = useAnalyticsLabels();
  const { filters, range, topic, transport } = props;
  const { alert, dimensions, metrics } = topic.view;
  const selected = metrics.find((it) => it.key === props.metric) ?? metrics[0];
  const tables = dimensions.filter((it) => it.table);
  const ranked = dimensions.filter((it) => !it.table);

  const { data, error } = useQuery<AdminAnalyticsViewResult>(
    {
      key: [
        "admin-analytics",
        transport.id,
        topic.name,
        "topic",
        selected.key,
        range,
        filters,
      ],
      staleTime: [1, "minute"],
      keepPreviousData: true,
      handler: () =>
        transport.readView(topic.name, {
          range,
          where: analyticsWhere(filters),
          metrics: metrics.map((it) => it.key),
          series: selected.key,
          lists: [
            ...tables.map((it) => ({
              by: it.key,
              metric: metrics[0].key,
              metrics: metrics.slice(1).map((other) => other.key),
              trend: true,
              limit: 100,
            })),
            ...ranked.map((it) => ({
              by: it.key,
              metric: selected.key,
              limit: 8,
            })),
          ],
          alert: alert !== undefined,
        }),
    },
    [transport, topic.name, selected.key, range, filters],
  );

  if (!data && error) {
    return (
      <AnalyticsMessage>
        {tr("admin.analytics.readError", {
          default: "The figures could not be read.",
        })}
      </AnalyticsMessage>
    );
  }

  const toggle = (by: string, value: AnalyticsFilters[string]): void =>
    props.onFilters(toggleAnalyticsFilter(filters, by, value));

  // What is drawn is named after the answer, not after the choice: the two
  // differ while the next answer is on its way.
  const drawn =
    metrics.find((it) => it.key === data?.series?.metric) ?? selected;
  const name = labels.metric(topic, drawn);
  const title =
    range === "today"
      ? tr("admin.analytics.perHour", { default: "$1 per hour", args: [name] })
      : tr("admin.analytics.perDay", { default: "$1 per day", args: [name] });
  const series: AnalyticsSeries = {
    name: data?.series?.previous
      ? range === "today"
        ? tr("admin.analytics.today", { default: "Today" })
        : tr("admin.analytics.thisPeriod", { default: "This period" })
      : name,
    color: "var(--series-1)",
    values: data?.series?.values ?? [],
  };
  const previous: AnalyticsSeries | undefined = data?.series?.previous && {
    name:
      range === "today"
        ? tr("admin.analytics.yesterday", { default: "Yesterday" })
        : tr("admin.analytics.previous", { default: "Previous" }),
    color: "var(--muted-foreground)",
    values: data.series.previous,
  };

  return (
    <div className="flex flex-col gap-3">
      {Object.keys(filters).length > 0 ? (
        <AnalyticsFilterChips
          topic={topic}
          filters={filters}
          onRemove={(by) => toggle(by, filters[by])}
        />
      ) : null}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-[repeat(auto-fit,minmax(150px,1fr))]">
        {metrics.map((metric) => (
          <AnalyticsTile
            key={metric.key}
            label={labels.metric(topic, metric)}
            metric={metric}
            range={range}
            figure={data?.metrics.find((it) => it.key === metric.key)}
            selected={metric.key === selected.key}
            onSelect={() => props.onMetric(metric.key)}
          />
        ))}
      </div>
      {data ? (
        <>
          <AnalyticsPanel
            title={title}
            aside={
              previous ? (
                <AnalyticsLegend
                  bars={!drawn.rate}
                  series={[series, previous]}
                />
              ) : null
            }
          >
            <AnalyticsPlot
              label={title}
              metric={drawn}
              buckets={data.buckets}
              partial={data.partial}
              missing={data.missing}
              series={[series]}
              previous={previous}
            />
          </AnalyticsPanel>
          {tables.map((dimension) => {
            const list = data.lists.find((it) => it.by === dimension.key);
            return list ? (
              <AnalyticsValuesTable
                key={dimension.key}
                topic={topic}
                dimension={dimension}
                filters={filters}
                list={list}
                alert={data.alert}
                onFilter={toggle}
              />
            ) : null;
          })}
          <div
            className={cn(
              "grid gap-3 lg:grid-cols-2",
              ranked.length % 3 === 0 && "xl:grid-cols-3",
              ranked.length === 1 && "lg:grid-cols-1",
              // Two wide ones, then three.
              ranked.length === 5 &&
                "xl:grid-cols-6 xl:[&>*]:col-span-2 xl:[&>*:nth-child(-n+2)]:col-span-3",
            )}
          >
            {ranked.map((dimension) => {
              const list = data.lists.find((it) => it.by === dimension.key);
              return list ? (
                <AnalyticsRankedList
                  key={dimension.key}
                  topic={topic}
                  dimension={dimension}
                  range={range}
                  filters={filters}
                  transport={transport}
                  list={list}
                  onFilter={toggle}
                />
              ) : null;
            })}
          </div>
        </>
      ) : (
        <Skeleton className="h-[306px] w-full rounded-xl" />
      )}
    </div>
  );
};
