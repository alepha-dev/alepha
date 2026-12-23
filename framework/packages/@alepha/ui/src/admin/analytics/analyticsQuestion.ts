import type {
  AnalyticsDimension,
  AnalyticsMetric,
  AnalyticsTopic,
} from "./analyticsPageTypes.ts";

/**
 * A metric of a dataset, split by one of its dimensions, by their keys.
 */
export interface AnalyticsQuestion {
  dataset?: string;
  metric?: string;
  by?: string;
}

export interface AnalyticsAsked {
  topic: AnalyticsTopic;
  metric: AnalyticsMetric;
  dimension: AnalyticsDimension;
}

/**
 * What a question means against the datasets there are: anything absent or
 * unknown is the first there is. A dataset with no dimension has nothing to
 * split by, and is never asked.
 */
export const readAnalyticsQuestion = (
  topics: AnalyticsTopic[],
  question: AnalyticsQuestion,
): AnalyticsAsked | undefined => {
  const askable = topics.filter((it) => it.view.dimensions.length > 0);
  const topic =
    askable.find((it) => it.name === question.dataset) ?? askable[0];
  if (!topic) return undefined;
  const { dimensions, metrics } = topic.view;
  return {
    topic,
    metric: metrics.find((it) => it.key === question.metric) ?? metrics[0],
    dimension: dimensions.find((it) => it.key === question.by) ?? dimensions[0],
  };
};
