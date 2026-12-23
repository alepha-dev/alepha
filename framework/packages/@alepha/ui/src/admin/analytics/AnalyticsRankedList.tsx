import type { AdminAnalyticsViewResult } from "alepha/api/analytics";
import { useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useState } from "react";

import { Button } from "../../core/Button.tsx";
import { analyticsWhere } from "./analyticsFilters.ts";
import { AnalyticsMessage } from "./AnalyticsMessage.tsx";
import type {
  AnalyticsDimension,
  AnalyticsFilter,
  AnalyticsFilters,
  AnalyticsRange,
  AnalyticsTopic,
} from "./analyticsPageTypes.ts";
import { AnalyticsPanel } from "./AnalyticsPanel.tsx";
import { AnalyticsRankedRow } from "./AnalyticsRankedRow.tsx";
import type { AnalyticsTransport } from "./analyticsTypes.ts";
import { useAnalyticsFormat } from "./useAnalyticsFormat.ts";
import { useAnalyticsLabels } from "./useAnalyticsLabels.ts";

type Row = AdminAnalyticsViewResult["lists"][number]["rows"][number];

export interface AnalyticsRankedListProps {
  topic: AnalyticsTopic;
  dimension: AnalyticsDimension;
  range: AnalyticsRange;
  filters: AnalyticsFilters;
  transport: AnalyticsTransport;
  /**
   * The first values, read with the page.
   */
  list: AdminAnalyticsViewResult["lists"][number];
  onFilter: (by: string, filter: AnalyticsFilter) => void;
}

/**
 * The values of one dimension in the order of the metric charted, each a
 * button that keeps it alone.
 */
export const AnalyticsRankedList = (props: AnalyticsRankedListProps) => {
  const { tr, l } = useI18n();
  const format = useAnalyticsFormat();
  const labels = useAnalyticsLabels();
  const [open, setOpen] = useState(false);
  const { dimension, filters, range, topic, transport } = props;
  const metric = topic.view.metrics.find((it) => it.key === props.list.metric);

  // Read apart, and only once asked for: a dimension may hold a thousand
  // values.
  const { data, loading } = useQuery<AdminAnalyticsViewResult>(
    {
      key: [
        "admin-analytics",
        transport.id,
        topic.name,
        "list",
        dimension.key,
        props.list.metric,
        range,
        filters,
      ],
      enabled: open,
      staleTime: [1, "minute"],
      handler: () =>
        transport.readView(topic.name, {
          range,
          where: analyticsWhere(filters),
          lists: [
            { by: dimension.key, metric: props.list.metric, limit: 1000 },
          ],
        }),
    },
    [
      transport,
      topic.name,
      dimension.key,
      props.list.metric,
      range,
      filters,
      open,
    ],
  );
  if (!metric) return null;

  const list = (open ? data?.lists[0] : undefined) ?? props.list;
  const weight = (row: Row): number => {
    if (metric.rank === "count") return row.count ?? 0;
    if (metric.rank === "volume" && metric.rate) return row.per ?? 0;
    return row.value ?? 0;
  };
  // Against the whole for a percentage read for itself, else the longest.
  const full =
    metric.format === "percent" &&
    (metric.rank === "highest" || metric.rank === "lowest")
      ? 1
      : Math.max(0, ...list.rows.map(weight));
  const figures = (row: Row): { main: string; aside?: string } => {
    const value =
      row.value === null
        ? tr("admin.analytics.noData", { default: "No data" })
        : format.figure(metric.format, row.value);
    if (metric.rank === "count") {
      return { main: format.figure("number", row.count ?? 0), aside: value };
    }
    if (metric.rank !== "volume") return { main: value };
    if (metric.rate) {
      return { main: value, aside: format.compact("number", row.per ?? 0) };
    }
    if (!list.total || row.value === null) return { main: value };
    const share = row.value / list.total;
    return {
      main: value,
      aside:
        share > 0 && share < 0.01
          ? `<${l(0.01, { number: { style: "percent" } })}`
          : l(share, {
              number: { style: "percent", maximumFractionDigits: 0 },
            }),
    };
  };

  return (
    <AnalyticsPanel title={labels.dimension(topic, dimension)}>
      {list.rows.length === 0 ? (
        <AnalyticsMessage>
          {tr("admin.analytics.nothing", { default: "Nothing recorded" })}
        </AnalyticsMessage>
      ) : (
        <div className="flex flex-col gap-0.5">
          {list.rows.map((row) => {
            const label = labels.value(topic, dimension.key, row);
            const key = row.key;
            return (
              <AnalyticsRankedRow
                key={String(key)}
                label={label}
                weight={full > 0 ? weight(row) / full : 0}
                {...figures(row)}
                aligned={metric.rank === "count" || metric.rank === "volume"}
                selected={filters[dimension.key]?.key === key}
                onSelect={
                  key === null
                    ? undefined
                    : () => props.onFilter(dimension.key, { key, label })
                }
              />
            );
          })}
        </div>
      )}
      {props.list.size > props.list.rows.length ? (
        <Button
          size="xs"
          variant="minimal"
          loading={open && loading && !data}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="text-muted-foreground mt-1.5"
        >
          {open
            ? tr("admin.analytics.showLess", { default: "Show less" })
            : tr("admin.analytics.showAll", {
                default: "Show all $1",
                args: [l(props.list.size)],
              })}
        </Button>
      ) : null}
    </AnalyticsPanel>
  );
};
