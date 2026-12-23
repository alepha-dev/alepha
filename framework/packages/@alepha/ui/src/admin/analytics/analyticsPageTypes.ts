import type {
  AdminAnalyticsRange,
  AdminDatasetDescriptor,
  AdminDatasetView,
} from "alepha/api/analytics";

export type AnalyticsRange = AdminAnalyticsRange;

/**
 * A dataset that has a page: one whose view was not turned off.
 */
export type AnalyticsTopic = AdminDatasetDescriptor & {
  view: AdminDatasetView;
};

export type AnalyticsMetric = AdminDatasetView["metrics"][number];

export type AnalyticsDimension = AdminDatasetView["dimensions"][number];

/**
 * One value kept, with the name it was picked under.
 */
export interface AnalyticsFilter {
  key: string | number;
  label: string;
}

/**
 * The value kept per dimension.
 */
export type AnalyticsFilters = Record<string, AnalyticsFilter>;

/**
 * One line of the chart, or its bars.
 */
export interface AnalyticsSeries {
  name: string;
  /**
   * A CSS colour.
   */
  color: string;
  values: (number | null)[];
}
