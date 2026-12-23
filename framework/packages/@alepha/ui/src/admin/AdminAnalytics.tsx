import type {
  AdminAnalyticsController,
  AdminAnalyticsTabController,
  AdminDatasetDescriptor,
  AnalyticsTabResource,
} from "alepha/api/analytics";
import { useClient, useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useQueryParams, useRouter } from "alepha/react/router";
import { SlidersHorizontal } from "lucide-react";
import { useMemo, useState } from "react";

import { Button } from "../core/Button.tsx";
import { Segmented } from "../core/Segmented.tsx";
import { Skeleton } from "../core/Skeleton.tsx";
import { AnalyticsExplore } from "./analytics/AnalyticsExplore.tsx";
import { AnalyticsMessage } from "./analytics/AnalyticsMessage.tsx";
import { AnalyticsOverview } from "./analytics/AnalyticsOverview.tsx";
import { analyticsPageQuerySchema } from "./analytics/analyticsPageQuerySchema.ts";
import type {
  AnalyticsFilters,
  AnalyticsRange,
  AnalyticsTopic,
} from "./analytics/analyticsPageTypes.ts";
import { AnalyticsSavedTab } from "./analytics/AnalyticsSavedTab.tsx";
import { storedAnalyticsQuestion } from "./analytics/analyticsSavedTabs.ts";
import { AnalyticsSaveTab } from "./analytics/AnalyticsSaveTab.tsx";
import { AnalyticsTabs } from "./analytics/AnalyticsTabs.tsx";
import { AnalyticsTopicView } from "./analytics/AnalyticsTopicView.tsx";
import type { AnalyticsTransport } from "./analytics/analyticsTypes.ts";
import { useAnalyticsFormat } from "./analytics/useAnalyticsFormat.ts";
import { useAnalyticsLabels } from "./analytics/useAnalyticsLabels.ts";
import { useAdminDetailTrail } from "./useAdminDetailTrail.ts";

export type { AnalyticsTransport };

const OVERVIEW = "overview";
const EXPLORE = "explore";
/**
 * Before the id of a saved tab.
 */
const SAVED = "tab:";
const RANGES: AnalyticsRange[] = ["today", "7d", "30d", "90d"];

export interface AdminAnalyticsProps {
  /**
   * Which analytics API answers. Defaults to the unrestricted admin surface
   * at `/api/admin/analytics/*`, behind `admin:analytics:read`.
   *
   * An app passes its own to show the page to a non-admin over a narrower
   * slice of the same datasets. Nothing below this line changes: a scoped
   * endpoint publishes its views with the pinned dimensions already removed,
   * so the page hides them by never being told they exist.
   */
  transport?: AnalyticsTransport;
}

/**
 * What the app measures: an overview of every dataset, a page per dataset,
 * and Explore for a question neither answers.
 *
 * Everything on it comes from the `view` each `$analytics` and `$eventLog`
 * declares, or from the one derived for it when it declares none. A dataset
 * with `view: false` is not shown.
 */
export const AdminAnalytics = (props: AdminAnalyticsProps) => {
  const client = useClient<AdminAnalyticsController>();
  const tabsClient = useClient<AdminAnalyticsTabController>();
  const router = useRouter<any>();
  const { tr } = useI18n();
  const labels = useAnalyticsLabels();
  const format = useAnalyticsFormat();
  const [query, setQuery] = useQueryParams(analyticsPageQuerySchema, {
    format: "querystring",
  });
  // By dataset, so that each keeps its own from one tab to the next. Never in
  // the URL: a value filtered on may name a person.
  const [filters, setFilters] = useState<Record<string, AnalyticsFilters>>({});

  // Registry lookups, not requests: false without the module the tabs are in,
  // and without the permission.
  const readsTabs = !props.transport && tabsClient.listAnalyticsTabs.can();
  const writesTabs = readsTabs && tabsClient.createAnalyticsTab.can();

  // Memoised because it is an effect dependency of every query below: a fresh
  // object each render would send them again forever.
  const adminTransport = useMemo<AnalyticsTransport>(
    () => ({
      id: "admin",
      listDatasets: () => client.listDatasets(),
      readView: (dataset, body, options) =>
        client.readView({ params: { name: dataset }, body }, options),
      tabs: readsTabs
        ? {
            list: () => tabsClient.listAnalyticsTabs(),
            save: writesTabs
              ? (tab, id) =>
                  id
                    ? tabsClient.updateAnalyticsTab({
                        params: { id },
                        body: tab,
                      })
                    : tabsClient.createAnalyticsTab({ body: tab })
              : undefined,
            remove: writesTabs
              ? (id) => tabsClient.deleteAnalyticsTab({ params: { id } })
              : undefined,
          }
        : undefined,
    }),
    [client, tabsClient, readsTabs, writesTabs],
  );
  const transport = props.transport ?? adminTransport;

  // A failure reaches the root toaster as any query's does, and the page
  // says so below instead of staying an empty pane.
  const { data: datasets, error } = useQuery<AdminDatasetDescriptor[]>(
    { handler: () => transport.listDatasets() },
    [transport],
  );
  const topics = (datasets ?? [])
    .filter((it): it is AnalyticsTopic => it.view !== null)
    .toSorted(
      (a, b) => (a.view.order ?? Infinity) - (b.view.order ?? Infinity) || 0,
    );

  // Apart from the datasets: the page is as useful without them.
  const saved = useQuery<AnalyticsTabResource[]>(
    {
      enabled: transport.tabs !== undefined,
      handler: async () => (await transport.tabs?.list()) ?? [],
    },
    [transport],
  );

  const range = query.range ?? "7d";
  const topic = topics.find((it) => it.name === query.view);
  const tab = topic
    ? undefined
    : saved.data?.find((it) => `${SAVED}${it.id}` === query.view);
  // Not the overview while the tab asked for may still be one of them.
  const waiting =
    !topic && query.view?.startsWith(SAVED) === true && saved.loading;
  const view =
    topic?.name ??
    (tab ? `${SAVED}${tab.id}` : query.view === EXPLORE ? EXPLORE : OVERVIEW);
  const hrefOf = (id: string) => {
    const params = new URLSearchParams(router.query as Record<string, string>);
    for (const name of ["metric", "dataset", "by"]) params.delete(name);
    if (id === OVERVIEW) params.delete("view");
    else params.set("view", id);
    // Explore starts from what is on screen.
    if (id === EXPLORE && topic) {
      params.set("dataset", topic.name);
      if (query.metric) params.set("metric", query.metric);
    }
    const search = params.toString();
    return search ? `${router.pathname}?${search}` : router.pathname;
  };
  const keep = (dataset: string, next: AnalyticsFilters) =>
    setFilters({ ...filters, [dataset]: next });
  const saveTab = transport.tabs?.save;
  const explore = tr("admin.analytics.explore", { default: "Explore" });

  // An app showing the page in a place of its own has a trail of its own.
  useAdminDetailTrail(
    "analytics",
    {
      label: tr("admin.nav.analytics", { default: "Analytics" }),
      href: router.pathname,
    },
    props.transport
      ? undefined
      : topic
        ? labels.title(topic)
        : tab
          ? tab.name
          : view === EXPLORE
            ? explore
            : undefined,
  );

  if (!datasets && error) {
    return (
      <AnalyticsMessage className="flex-1">
        {tr("admin.analytics.datasetsError", {
          default: "The analytics datasets could not be loaded.",
        })}
      </AnalyticsMessage>
    );
  }

  if (datasets && topics.length === 0) {
    return (
      <AnalyticsMessage className="flex-1">
        {tr("admin.analytics.noDatasets", {
          default: "No analytics datasets are declared in this app.",
        })}
      </AnalyticsMessage>
    );
  }

  // Contained, or the width of every tab end to end counts as this page's own:
  // a shell whose content cannot shrink below it grows past the window.
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col contain-inline-size">
      <div className="flex flex-none flex-wrap items-center gap-2 border-b px-3 pb-2.5 md:px-5 xl:h-12 xl:flex-nowrap xl:gap-3 xl:pb-0">
        <AnalyticsTabs
          value={view}
          tabs={[
            {
              id: OVERVIEW,
              label: tr("admin.analytics.overview", { default: "Overview" }),
              href: hrefOf(OVERVIEW),
            },
            ...topics.map((it) => ({
              id: it.name,
              label: labels.title(it),
              href: hrefOf(it.name),
            })),
            ...(saved.data ?? []).map((it) => ({
              id: `${SAVED}${it.id}`,
              label: it.name,
              href: hrefOf(`${SAVED}${it.id}`),
            })),
          ]}
        />
        <Segmented
          size="sm"
          aria-label={tr("admin.analytics.period", { default: "Period" })}
          className="flex-none"
          options={RANGES.map((it) => ({
            value: it,
            label: format.range(it),
          }))}
          value={range}
          onChange={(value) =>
            setQuery({
              ...query,
              range: value === "7d" ? undefined : (value as AnalyticsRange),
            })
          }
        />
        <Button
          size="sm"
          variant="outlined"
          href={hrefOf(EXPLORE)}
          aria-current={view === EXPLORE ? "page" : undefined}
          className="aria-[current=page]:border-primary aria-[current=page]:text-primary-text flex-none"
        >
          <SlidersHorizontal aria-hidden />
          {explore}
        </Button>
      </div>
      <div
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scroll region must take focus for the keyboard to scroll it (WCAG 2.1.1); the lint rule does not know scroll containers
        tabIndex={0}
        className="focus-visible:ring-ring/50 min-h-0 flex-1 overflow-y-auto p-3 outline-none ring-inset focus-visible:ring-2 md:p-5"
      >
        {!datasets || (waiting && !tab) ? (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,300px),1fr))] gap-3 xl:grid-cols-4">
            {[0, 1, 2, 3].map((it) => (
              <Skeleton key={it} className="h-[212px] rounded-xl" />
            ))}
          </div>
        ) : topic ? (
          <AnalyticsTopicView
            // One dataset's answer never stands in for another's.
            key={topic.name}
            topic={topic}
            range={range}
            transport={transport}
            metric={query.metric}
            onMetric={(metric) => setQuery({ ...query, metric })}
            filters={filters[topic.name] ?? EMPTY}
            onFilters={(next) => keep(topic.name, next)}
          />
        ) : view === EXPLORE ? (
          <AnalyticsExplore
            topics={topics}
            range={range}
            transport={transport}
            question={query}
            onQuestion={(question) =>
              setQuery({ view: query.view, range: query.range, ...question })
            }
            filters={filters}
            onFilters={keep}
            actions={
              saveTab
                ? (asked) => (
                    <AnalyticsSaveTab
                      question={storedAnalyticsQuestion(asked)}
                      name={tr("admin.analytics.metricBy", {
                        default: "$1 by $2",
                        args: [
                          labels.metric(asked.topic, asked.metric),
                          labels
                            .dimension(asked.topic, asked.dimension)
                            .toLowerCase(),
                        ],
                      })}
                      onSave={saveTab}
                      onSaved={async (it) => {
                        await saved.refetch();
                        await router.push(hrefOf(`${SAVED}${it.id}`));
                      }}
                    />
                  )
                : undefined
            }
          />
        ) : tab ? (
          <AnalyticsSavedTab
            key={tab.id}
            tab={tab}
            topics={topics}
            range={range}
            transport={transport}
            onSaved={() => saved.refetch()}
            onDeleted={async () => {
              await router.push(hrefOf(OVERVIEW));
              await saved.refetch();
            }}
          />
        ) : (
          <AnalyticsOverview
            topics={topics}
            range={range}
            transport={transport}
            hrefOf={hrefOf}
          />
        )}
      </div>
    </div>
  );
};

/**
 * One object for every render: the filters are an effect dependency.
 */
const EMPTY: AnalyticsFilters = {};

export default AdminAnalytics;
