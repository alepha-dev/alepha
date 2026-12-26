import { $inject, z } from "alepha";
import { $secure } from "alepha/security";
import { $action } from "alepha/server";

import { adminAnalyticsQuerySchema } from "../schemas/adminAnalyticsQuerySchema.ts";
import { adminAnalyticsResultSchema } from "../schemas/adminAnalyticsResultSchema.ts";
import { adminAnalyticsViewQuerySchema } from "../schemas/adminAnalyticsViewQuerySchema.ts";
import { adminAnalyticsViewResultSchema } from "../schemas/adminAnalyticsViewResultSchema.ts";
import { adminDatasetSchema } from "../schemas/adminDatasetSchema.ts";
import { AdminAnalyticsService } from "../services/AdminAnalyticsService.ts";
import { AnalyticsViewService } from "../services/AnalyticsViewService.ts";

/**
 * Admin-facing read surface over declared analytics datasets.
 *
 * Permissions follow the `admin:<module>:<verb>` convention so a role
 * granting `admin:*` covers this surface too.
 */
export class AdminAnalyticsController {
  protected readonly url = "/admin/analytics";
  protected readonly group = "admin:analytics";
  protected readonly service = $inject(AdminAnalyticsService);
  protected readonly views = $inject(AnalyticsViewService);

  public readonly listDatasets = $action({
    method: "GET",
    path: `${this.url}/datasets`,
    group: this.group,
    use: [$secure({ permissions: ["admin:analytics:read"] })],
    description: "List declared analytics datasets",
    schema: {
      response: z.array(adminDatasetSchema),
    },
    handler: () => this.service.listDatasets(),
  });

  public readonly queryDataset = $action({
    method: "POST",
    path: `${this.url}/datasets/:name/query`,
    group: this.group,
    use: [$secure({ permissions: ["admin:analytics:read"] })],
    description: "Run an aggregate query against one dataset",
    schema: {
      params: z.object({ name: z.text() }),
      body: adminAnalyticsQuerySchema,
      response: adminAnalyticsResultSchema,
    },
    handler: ({ params, body }) => this.service.queryDataset(params.name, body),
  });

  public readonly readView = $action({
    method: "POST",
    path: `${this.url}/datasets/:name/view`,
    group: this.group,
    use: [$secure({ permissions: ["admin:analytics:read"] })],
    description:
      "Read the figures, the series, the named lists and the alert of one dataset's view",
    rules: {
      "db.repeated-query": {
        limit: 30,
        reason:
          "A query or two per dimension the view lists, and one more per dimension filtered: the view's declaration bounds both",
      },
    },
    schema: {
      params: z.object({ name: z.text() }),
      body: adminAnalyticsViewQuerySchema,
      response: adminAnalyticsViewResultSchema,
    },
    handler: ({ params, body }) => this.views.read(params.name, body),
  });
}
