import { $inject, z } from "alepha";
import { $secure } from "alepha/security";
import { $action, okSchema } from "alepha/server";

import { analyticsTabSchema } from "../schemas/analyticsTabSchema.ts";
import { saveAnalyticsTabSchema } from "../schemas/saveAnalyticsTabSchema.ts";
import { AnalyticsTabService } from "../services/AnalyticsTabService.ts";

/**
 * The questions saved as tabs of the analytics page. Reading them needs
 * `admin:analytics:read`, changing them `admin:analytics:write`.
 */
export class AdminAnalyticsTabController {
  protected readonly url = "/admin/analytics/tabs";
  protected readonly group = "admin:analytics";
  protected readonly tabs = $inject(AnalyticsTabService);

  public readonly listAnalyticsTabs = $action({
    method: "GET",
    path: this.url,
    group: this.group,
    use: [$secure({ permissions: ["admin:analytics:read"] })],
    description: "List the questions saved as tabs of the analytics page",
    schema: {
      response: z.array(analyticsTabSchema),
    },
    handler: () => this.tabs.list(),
  });

  public readonly createAnalyticsTab = $action({
    method: "POST",
    path: this.url,
    group: this.group,
    use: [$secure({ permissions: ["admin:analytics:write"] })],
    description: "Save a question as a tab of the analytics page",
    schema: {
      body: saveAnalyticsTabSchema,
      response: analyticsTabSchema,
    },
    handler: ({ body, user }) => this.tabs.create(body, { userId: user?.id }),
  });

  public readonly updateAnalyticsTab = $action({
    method: "PUT",
    path: `${this.url}/:id`,
    group: this.group,
    use: [$secure({ permissions: ["admin:analytics:write"] })],
    description: "Change the question a tab of the analytics page asks",
    schema: {
      params: z.object({ id: z.uuid() }),
      body: saveAnalyticsTabSchema,
      response: analyticsTabSchema,
    },
    handler: ({ params, body }) => this.tabs.update(params.id, body),
  });

  public readonly deleteAnalyticsTab = $action({
    method: "DELETE",
    path: `${this.url}/:id`,
    group: this.group,
    use: [$secure({ permissions: ["admin:analytics:write"] })],
    description: "Delete a tab of the analytics page",
    schema: {
      params: z.object({ id: z.uuid() }),
      response: okSchema,
    },
    handler: async ({ params }) => {
      await this.tabs.delete(params.id);
      return { ok: true };
    },
  });
}
