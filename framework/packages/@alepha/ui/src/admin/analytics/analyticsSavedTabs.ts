import type {
  AdminAnalyticsViewResult,
  AnalyticsTabResource,
  SaveAnalyticsTab,
} from "alepha/api/analytics";

import type { AnalyticsFilters, AnalyticsTopic } from "./analyticsPageTypes.ts";
import type { AnalyticsAsked } from "./analyticsQuestion.ts";

/**
 * A question with its filters, as Explore holds it.
 */
export type AnalyticsAskedFiltered = AnalyticsAsked & {
  filters: AnalyticsFilters;
};

/**
 * Whether every key a tab stores is still in the views. A dataset is code,
 * and may have lost one since the tab was saved.
 */
export const isAnalyticsTabAskable = (
  topics: AnalyticsTopic[],
  tab: AnalyticsTabResource,
): boolean => {
  const view = topics.find((it) => it.name === tab.dataset)?.view;
  return (
    view !== undefined &&
    view.metrics.some((it) => it.key === tab.metric) &&
    [tab.dimension, ...Object.keys(tab.filters)].every((by) =>
      view.dimensions.some((it) => it.key === by),
    )
  );
};

/**
 * A tab's filters under the names the server gives them, and under their
 * stored key until it has.
 */
export const savedAnalyticsFilters = (
  tab: AnalyticsTabResource,
  named: AdminAnalyticsViewResult["filters"] = [],
): AnalyticsFilters =>
  Object.fromEntries(
    Object.entries(tab.filters).map(([by, key]) => [
      by,
      {
        key,
        label:
          named.find((it) => it.by === by && it.key === key)?.label ??
          String(key),
      },
    ]),
  );

/**
 * The question as a tab stores it: keys only.
 */
export const storedAnalyticsQuestion = (
  asked: AnalyticsAskedFiltered,
): Omit<SaveAnalyticsTab, "name"> & {
  filters: Record<string, string | number>;
} => ({
  dataset: asked.topic.name,
  metric: asked.metric.key,
  dimension: asked.dimension.key,
  filters: Object.fromEntries(
    Object.entries(asked.filters).map(([by, it]) => [by, it.key]),
  ),
});
