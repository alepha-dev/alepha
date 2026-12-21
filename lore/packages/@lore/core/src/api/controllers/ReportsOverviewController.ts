import { $inject, z } from "alepha";
import { $action } from "alepha/server";
import { $etag } from "alepha/server/etag";

import { reportsOverviewSchema } from "../schemas/reportsOverviewSchema.ts";
import { reportsQuerySchema } from "../schemas/reportsQuerySchema.ts";
import { $ownsProject } from "../security/$ownsProject.ts";
import { ReportsOverviewRegistry } from "../services/ReportsOverviewRegistry.ts";

/**
 * The Reports Overview tab (#Q5981): every module's period at a glance, and
 * what needs a look.
 */
export class ReportsOverviewController {
  protected readonly overview = $inject(ReportsOverviewRegistry);

  getReportsOverview = $action({
    path: "/getReportsOverview/:id",
    method: "GET",
    use: [
      $etag({
        control: { private: true, maxAge: 60, staleWhileRevalidate: 300 },
      }),
      $ownsProject({ requires: "stats:read", param: "id" }),
    ],
    schema: {
      params: z.object({ id: z.integer() }),
      query: reportsQuerySchema,
      response: reportsOverviewSchema,
    },
    handler: ({ params, query, user }) =>
      this.overview.read(params.id, query, user),
  });
}
