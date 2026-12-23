import { $inject, z } from "alepha";
import {
  adminAnalyticsQuerySchema,
  adminAnalyticsResultSchema,
  adminAnalyticsViewQuerySchema,
  adminAnalyticsViewResultSchema,
  adminDatasetSchema,
  type AnalyticsTabResource,
  analyticsTabSchema,
  saveAnalyticsTabSchema,
} from "alepha/api/analytics";
import { $action, okSchema } from "alepha/server";

import { ShowcaseAnalytics } from "./ShowcaseAnalytics.ts";

/**
 * Stands in for `AdminAnalyticsController`.
 *
 * ⚠️ Property names ARE action names and must match the real controller.
 *
 * Unlike every other fixture here, `queryDataset` computes its answer from the
 * request instead of returning a canned one. The explorer lets a reader change
 * the grouping, the window and the measures, and a fixed result would answer
 * every question identically - which reads as controls that do nothing.
 */
export class ShowcaseAnalyticsController {
  protected readonly analytics = $inject(ShowcaseAnalytics);

  /**
   * The saved tabs, until the showcase restarts. The first one names a
   * metric that never was, which is what a tab outlives its dataset as.
   */
  protected tabs: AnalyticsTabResource[] = [
    {
      id: "00000000-0000-4000-8000-000000000001",
      name: "Bounces",
      dataset: "pageviews",
      metric: "bounces",
      dimension: "country",
      filters: {},
    },
  ];

  public readonly listDatasets = $action({
    method: "GET",
    path: "/admin/analytics/datasets",
    schema: {
      response: z.array(adminDatasetSchema),
    },
    handler: () => this.analytics.datasets(),
  });

  public readonly queryDataset = $action({
    method: "POST",
    path: "/admin/analytics/datasets/:name/query",
    schema: {
      params: z.object({ name: z.text() }),
      body: adminAnalyticsQuerySchema,
      response: adminAnalyticsResultSchema,
    },
    handler: ({ body }) => this.analytics.query(body),
  });

  public readonly readView = $action({
    method: "POST",
    path: "/admin/analytics/datasets/:name/view",
    schema: {
      params: z.object({ name: z.text() }),
      body: adminAnalyticsViewQuerySchema,
      response: adminAnalyticsViewResultSchema,
    },
    handler: ({ params, body }) => this.analytics.view(params.name, body),
  });

  public readonly listAnalyticsTabs = $action({
    method: "GET",
    path: "/admin/analytics/tabs",
    schema: { response: z.array(analyticsTabSchema) },
    handler: () => this.tabs,
  });

  public readonly createAnalyticsTab = $action({
    method: "POST",
    path: "/admin/analytics/tabs",
    schema: { body: saveAnalyticsTabSchema, response: analyticsTabSchema },
    handler: ({ body }) => {
      const tab = {
        ...body,
        id: crypto.randomUUID(),
        filters: body.filters ?? {},
      };
      this.tabs = [...this.tabs, tab];
      return tab;
    },
  });

  public readonly updateAnalyticsTab = $action({
    method: "PUT",
    path: "/admin/analytics/tabs/:id",
    schema: {
      params: z.object({ id: z.uuid() }),
      body: saveAnalyticsTabSchema,
      response: analyticsTabSchema,
    },
    handler: ({ params, body }) => {
      const tab = { ...body, id: params.id, filters: body.filters ?? {} };
      this.tabs = this.tabs.map((it) => (it.id === params.id ? tab : it));
      return tab;
    },
  });

  public readonly deleteAnalyticsTab = $action({
    method: "DELETE",
    path: "/admin/analytics/tabs/:id",
    schema: { params: z.object({ id: z.uuid() }), response: okSchema },
    handler: ({ params }) => {
      this.tabs = this.tabs.filter((it) => it.id !== params.id);
      return { ok: true };
    },
  });
}
