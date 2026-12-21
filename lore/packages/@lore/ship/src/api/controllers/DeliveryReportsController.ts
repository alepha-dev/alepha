import { $ownsProject, ProjectReportRegistry } from "@lore/core/api";
import { reportsDeliverySchema, reportsQuerySchema } from "@lore/core/schemas";
import { $inject, z } from "alepha";
import { $action } from "alepha/server";
import { $etag } from "alepha/server/etag";

import { ProjectDeliveryReportService } from "../services/ProjectDeliveryReportService.ts";

/**
 * The Reports Delivery tab (#Q5978). It quotes errors, so it asks for their
 * read beside `stats:read`.
 */
export class DeliveryReportsController {
  protected readonly reports = $inject(ProjectDeliveryReportService);
  protected readonly sections = $inject(ProjectReportRegistry);

  constructor() {
    this.sections.register(
      "delivery",
      (id, query) => this.reports.report(id, query),
      "error:read",
    );
  }

  getReportsDelivery = $action({
    path: "/getReportsDelivery/:id",
    method: "GET",
    use: [
      $etag({
        control: { private: true, maxAge: 60, staleWhileRevalidate: 300 },
      }),
      $ownsProject({ requires: "stats:read", param: "id" }),
      $ownsProject({ requires: "error:read", param: "id" }),
    ],
    schema: {
      params: z.object({ id: z.integer() }),
      query: reportsQuerySchema,
      response: reportsDeliverySchema,
    },
    handler: ({ params, query }) => this.reports.report(params.id, query),
  });
}
