import type { AdminAnalyticsViewResult } from "alepha/api/analytics";
import { useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";

import { Skeleton } from "../../core/Skeleton.tsx";
import { AnalyticsAnswerTable } from "./AnalyticsAnswerTable.tsx";
import { analyticsWhere } from "./analyticsFilters.ts";
import { AnalyticsLegend } from "./AnalyticsLegend.tsx";
import { AnalyticsMessage } from "./AnalyticsMessage.tsx";
import type {
  AnalyticsDimension,
  AnalyticsFilter,
  AnalyticsFilters,
  AnalyticsMetric,
  AnalyticsRange,
  AnalyticsTopic,
} from "./analyticsPageTypes.ts";
import { AnalyticsPanel } from "./AnalyticsPanel.tsx";
import { AnalyticsPlot } from "./AnalyticsPlot.tsx";
import type { AnalyticsTransport } from "./analyticsTypes.ts";
import { useAnalyticsLabels } from "./useAnalyticsLabels.ts";

/**
 * How many values the chart draws, and how many the table lists. Five lines
 * are what a chart keeps apart by colour.
 */
const LINES = 5;
const ROWS = 25;

export interface AnalyticsAnswerProps {
  topic: AnalyticsTopic;
  metric: AnalyticsMetric;
  dimension: AnalyticsDimension;
  range: AnalyticsRange;
  filters: AnalyticsFilters;
  transport: AnalyticsTransport;
  /**
   * Absent where the values cannot be filtered on: a tab someone saved.
   */
  onFilter?: (by: string, filter: AnalyticsFilter) => void;
}

/**
 * A metric split by a dimension: its first values over time, then the list.
 */
export const AnalyticsAnswer = (props: AnalyticsAnswerProps) => {
  const { tr } = useI18n();
  const labels = useAnalyticsLabels();
  const { dimension, filters, metric, range, topic, transport } = props;
  const { data, error } = useQuery<AdminAnalyticsViewResult>(
    {
      key: [
        "admin-analytics",
        transport.id,
        topic.name,
        "answer",
        dimension.key,
        metric.key,
        range,
        // Not the names beside them: a saved tab learns those later.
        analyticsWhere(filters),
      ],
      staleTime: [1, "minute"],
      keepPreviousData: true,
      handler: () =>
        transport.readView(topic.name, {
          range,
          where: analyticsWhere(filters),
          lists: [
            {
              by: dimension.key,
              metric: metric.key,
              trend: true,
              narrow: true,
              limit: ROWS,
            },
          ],
        }),
    },
    [transport, topic.name, dimension.key, metric.key, range, filters],
  );

  if (!data) {
    return error ? (
      <AnalyticsMessage>
        {tr("admin.analytics.readError", {
          default: "The figures could not be read.",
        })}
      </AnalyticsMessage>
    ) : (
      <Skeleton className="h-[330px] w-full rounded-xl" />
    );
  }

  const list = data.lists[0];
  // Named after the answer: the next one may still be on its way.
  const drawn =
    topic.view.metrics.find((it) => it.key === list?.metric) ?? metric;
  const title = tr("admin.analytics.metricBy", {
    default: "$1 by $2",
    args: [
      labels.metric(topic, drawn),
      labels.dimension(topic, dimension).toLowerCase(),
    ],
  });
  if (!list || list.rows.length === 0) {
    return (
      <AnalyticsPanel title={title}>
        <AnalyticsMessage>
          {tr("admin.analytics.nothing", { default: "Nothing recorded" })}
        </AnalyticsMessage>
      </AnalyticsPanel>
    );
  }

  const series = list.rows.slice(0, LINES).map((row, index) => ({
    name: labels.value(topic, dimension.key, row),
    color: `var(--series-${index + 1})`,
    values: row.trend ?? [],
  }));

  return (
    <>
      <AnalyticsPanel title={title}>
        <div className="-mt-0.5 mb-2.5">
          <AnalyticsLegend series={series} />
        </div>
        <AnalyticsPlot
          label={title}
          // Always lines: bars side by side do not compare five values.
          lines
          metric={drawn}
          buckets={data.buckets}
          partial={data.partial}
          missing={data.missing}
          series={series}
        />
      </AnalyticsPanel>
      <AnalyticsAnswerTable
        topic={topic}
        metric={drawn}
        dimension={dimension}
        list={list}
        colors={series.map((it) => it.color)}
        selected={filters[dimension.key]?.key}
        onFilter={props.onFilter}
      />
    </>
  );
};
