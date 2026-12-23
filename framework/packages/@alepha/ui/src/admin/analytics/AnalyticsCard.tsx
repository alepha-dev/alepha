import type { AdminAnalyticsViewResult } from "alepha/api/analytics";
import { useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";

import { Skeleton } from "../../core/Skeleton.tsx";
import { AnalyticsAlertBadge } from "./AnalyticsAlertBadge.tsx";
import { AnalyticsChange } from "./AnalyticsChange.tsx";
import type { AnalyticsRange, AnalyticsTopic } from "./analyticsPageTypes.ts";
import { AnalyticsSparkline } from "./AnalyticsSparkline.tsx";
import type { AnalyticsTransport } from "./analyticsTypes.ts";
import { useAnalyticsFormat } from "./useAnalyticsFormat.ts";
import { useAnalyticsLabels } from "./useAnalyticsLabels.ts";

export interface AnalyticsCardProps {
  topic: AnalyticsTopic;
  range: AnalyticsRange;
  transport: AnalyticsTransport;
  /**
   * The dataset's page.
   */
  href: string;
}

/**
 * A dataset on the overview: its first metric, how it moved, its shape and
 * the three values at the top of it. The whole card is the link.
 */
export const AnalyticsCard = (props: AnalyticsCardProps) => {
  const { tr } = useI18n();
  const format = useAnalyticsFormat();
  const labels = useAnalyticsLabels();
  const { range, topic, transport } = props;
  const metric = topic.view.metrics[0];
  const top = topic.view.top;
  const { data, error } = useQuery<AdminAnalyticsViewResult>(
    {
      key: ["admin-analytics", transport.id, topic.name, "card", range],
      staleTime: [1, "minute"],
      keepPreviousData: true,
      handler: () =>
        transport.readView(
          topic.name,
          {
            range,
            metrics: [metric.key],
            series: metric.key,
            lists: top
              ? [{ by: top, metric: metric.key, limit: 3 }]
              : undefined,
            alert: topic.view.alert !== undefined,
          },
          {
            rules: {
              "ui.repeated-action": {
                enabled: false,
                reason:
                  "one read per dataset of the overview: each card is drawn, or fails, on its own",
              },
            },
          },
        ),
      // The card says it in place: one dataset out of reach is no toast.
      onError: () => {},
    },
    [transport, topic.name, range],
  );
  const figure = data?.metrics[0];
  const unit = labels.unit(topic);

  return (
    <Link
      href={props.href}
      data-testid={`analytics-card-${topic.name}`}
      className="bg-card hover:border-foreground/30 focus-visible:ring-ring/50 flex min-w-0 flex-col rounded-xl border p-3.5 transition-colors outline-none focus-visible:ring-[3px]"
    >
      <span className="flex h-5 items-center gap-2">
        <span className="text-muted-foreground min-w-0 flex-1 truncate text-[13px] font-medium">
          {labels.title(topic)}
        </span>
        {data?.alert && data.alert.count > 0 ? (
          <AnalyticsAlertBadge firing>
            {labels.alert(topic, data.alert.count)}
          </AnalyticsAlertBadge>
        ) : null}
        {figure ? (
          <AnalyticsChange
            format={metric.format}
            value={figure.change}
            range={range}
          />
        ) : null}
      </span>
      {!data && error ? (
        <span className="text-muted-foreground flex flex-1 items-center justify-center py-8 text-[13px]">
          {tr("admin.analytics.readError", {
            default: "The figures could not be read.",
          })}
        </span>
      ) : data && figure ? (
        <>
          <span className="mt-1.5 truncate text-[28px] leading-[1.1] font-semibold tracking-tight tabular-nums">
            {figure.value === null ? (
              tr("admin.analytics.noData", { default: "No data" })
            ) : (
              <>
                {format.figure(metric.format, figure.value)}
                {unit ? (
                  <span className="text-muted-foreground ms-1.5 text-[13px] font-medium tracking-normal">
                    {unit}
                  </span>
                ) : null}
              </>
            )}
          </span>
          <AnalyticsSparkline
            metric={metric}
            values={data.series?.values ?? []}
            className="mt-3 mb-2.5 h-[52px] w-full"
          />
          <span className="flex min-h-[75px] w-full flex-col border-t pt-2">
            {data.lists[0]?.rows.map((row) => (
              <span
                key={String(row.key)}
                className="flex gap-3 text-[12.5px] leading-[22px]"
              >
                <span className="min-w-0 flex-1 truncate">
                  {labels.value(topic, data.lists[0].by, row)}
                </span>
                <span className="text-muted-foreground tabular-nums">
                  {row.value === null
                    ? ""
                    : format.figure(metric.format, row.value)}
                </span>
              </span>
            ))}
          </span>
        </>
      ) : (
        <>
          <Skeleton className="mt-1.5 h-[31px] w-28" />
          <Skeleton className="mt-3 mb-2.5 h-[52px] w-full" />
          <span className="flex h-[75px] flex-col gap-2 border-t pt-3">
            <Skeleton className="h-3.5 w-full" />
            <Skeleton className="h-3.5 w-3/4" />
            <Skeleton className="h-3.5 w-1/2" />
          </span>
        </>
      )}
    </Link>
  );
};
