import type {
  AdminAnalyticsViewQuery,
  AdminAnalyticsViewResult,
  AdminDatasetDescriptor,
  AnalyticsTabResource,
  SaveAnalyticsTab,
} from "alepha/api/analytics";
import type { ClientRequestOptions } from "alepha/server";

/**
 * How the analytics page reaches an analytics API.
 *
 * The page is generic over any dataset because it reads the metrics and the
 * dimensions out of the views it is handed. This is the second half of that:
 * it is generic over *which* endpoint answers, so one page serves the
 * unrestricted admin surface and an app's own scoped one with no branch
 * anywhere inside it.
 *
 * There is deliberately no `scope` or `pinned` member. A scoped endpoint
 * publishes views with its pinned dimensions already removed, so the whole
 * page hides them by knowing nothing about them. A pin the page had to
 * remember to honour would be a pin some future control forgets.
 */
export interface AnalyticsTransport {
  /**
   * Names what this transport reads, and keys the answers kept: two scopes
   * on one app must not share it, or one shows the figures of the other.
   */
  id: string;
  listDatasets: () => Promise<AdminDatasetDescriptor[]>;
  readView: (
    dataset: string,
    body: AdminAnalyticsViewQuery,
    options?: ClientRequestOptions,
  ) => Promise<AdminAnalyticsViewResult>;
  /**
   * The questions saved as tabs. Absent where none can be: the page then
   * shows no control about them.
   */
  tabs?: AnalyticsTabsTransport;
}

/**
 * How the page reads the saved tabs, and changes them where it may.
 */
export interface AnalyticsTabsTransport {
  list: () => Promise<AnalyticsTabResource[]>;
  /**
   * A new tab, or the one with this id. Absent for who may only read them.
   */
  save?: (tab: SaveAnalyticsTab, id?: string) => Promise<AnalyticsTabResource>;
  remove?: (id: string) => Promise<unknown>;
}
