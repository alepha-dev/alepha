import type { AdminAnalyticsViewResult } from "alepha/api/analytics";
import { useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useEffect, useRef, useState } from "react";

import { Button } from "../../core/Button.tsx";
import { Input } from "../../core/Input.tsx";
import { Skeleton } from "../../core/Skeleton.tsx";
import { analyticsWhere } from "./analyticsFilters.ts";
import { AnalyticsMessage } from "./AnalyticsMessage.tsx";
import type {
  AnalyticsDimension,
  AnalyticsFilter,
  AnalyticsFilters,
  AnalyticsMetric,
  AnalyticsRange,
  AnalyticsTopic,
} from "./analyticsPageTypes.ts";
import type { AnalyticsTransport } from "./analyticsTypes.ts";
import { useAnalyticsLabels } from "./useAnalyticsLabels.ts";

/**
 * How many values are drawn at once. The search reaches the others.
 */
const SHOWN = 100;

export interface AnalyticsValuePickerProps {
  topic: AnalyticsTopic;
  dimension: AnalyticsDimension;
  metric: AnalyticsMetric;
  range: AnalyticsRange;
  filters: AnalyticsFilters;
  transport: AnalyticsTransport;
  onPick: (filter: AnalyticsFilter) => void;
}

/**
 * The values of a dimension over the period, searched by the name shown.
 */
export const AnalyticsValuePicker = (props: AnalyticsValuePickerProps) => {
  const { tr } = useI18n();
  const labels = useAnalyticsLabels();
  const [search, setSearch] = useState("");
  const input = useRef<HTMLInputElement>(null);
  // It takes the place of the dimension just picked, which held the focus.
  useEffect(() => input.current?.focus(), []);
  const { dimension, filters, metric, range, topic, transport } = props;
  const { data, error } = useQuery<AdminAnalyticsViewResult>(
    {
      key: [
        "admin-analytics",
        transport.id,
        topic.name,
        "list",
        dimension.key,
        metric.key,
        range,
        filters,
      ],
      staleTime: [1, "minute"],
      handler: () =>
        transport.readView(topic.name, {
          range,
          where: analyticsWhere(filters),
          lists: [{ by: dimension.key, metric: metric.key, limit: 1000 }],
        }),
    },
    [transport, topic.name, dimension.key, metric.key, range, filters],
  );
  const wanted = search.trim().toLowerCase();
  const values = (data?.lists[0]?.rows ?? [])
    .flatMap(({ key, label }) =>
      key === null
        ? []
        : [{ key, label: labels.value(topic, dimension.key, { key, label }) }],
    )
    .filter((it) => it.label.toLowerCase().includes(wanted))
    .slice(0, SHOWN);
  const name = tr("admin.analytics.search", { default: "Search" });

  return (
    <>
      <Input
        ref={input}
        type="search"
        value={search}
        placeholder={name}
        aria-label={name}
        className="mb-1 h-8 flex-none"
        onChange={(event) => setSearch(event.currentTarget.value)}
      />
      <div className="flex max-h-64 flex-col overflow-y-auto">
        {!data && error ? (
          <AnalyticsMessage className="min-h-16">
            {tr("admin.analytics.readError", {
              default: "The figures could not be read.",
            })}
          </AnalyticsMessage>
        ) : !data ? (
          [0, 1, 2].map((it) => (
            <Skeleton key={it} className="mx-2 my-1.5 h-4" />
          ))
        ) : values.length === 0 ? (
          <AnalyticsMessage className="min-h-16">
            {tr("admin.analytics.nothing", { default: "Nothing recorded" })}
          </AnalyticsMessage>
        ) : (
          values.map((it) => (
            <Button
              key={String(it.key)}
              size="sm"
              variant="minimal"
              title={it.label}
              className="w-full flex-none justify-start font-normal"
              onClick={() => props.onPick(it)}
            >
              <span className="truncate">{it.label}</span>
            </Button>
          ))
        )}
      </div>
    </>
  );
};
