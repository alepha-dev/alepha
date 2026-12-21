import { $ownsProject, ProjectReportRegistry } from "@lore/core/api";
import { reportsFoliosSchema, reportsQuerySchema } from "@lore/core/schemas";
import { $inject, z } from "alepha";
import { $action } from "alepha/server";
import { $etag } from "alepha/server/etag";

import { ProjectFoliosReportService } from "../services/ProjectFoliosReportService.ts";

/**
 * The Reports Folios tab (#Q5980). It names folios, so it asks for their read
 * beside `stats:read`.
 */
export class FoliosReportsController {
  protected readonly reports = $inject(ProjectFoliosReportService);
  protected readonly sections = $inject(ProjectReportRegistry);

  constructor() {
    this.sections.register(
      "folios",
      (id, query) => this.reports.report(id, query),
      "folio:read",
    );
  }

  getReportsFolios = $action({
    path: "/getReportsFolios/:id",
    method: "GET",
    use: [
      $etag({
        control: { private: true, maxAge: 60, staleWhileRevalidate: 300 },
      }),
      $ownsProject({ requires: "stats:read", param: "id" }),
      $ownsProject({ requires: "folio:read", param: "id" }),
    ],
    schema: {
      params: z.object({ id: z.integer() }),
      query: reportsQuerySchema,
      response: reportsFoliosSchema,
    },
    handler: ({ params, query }) => this.reports.report(params.id, query),
  });
}
