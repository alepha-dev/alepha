import { $ownsProject, ProjectReportRegistry } from "@lore/core/api";
import { reportsAgentsSchema, reportsQuerySchema } from "@lore/core/schemas";
import { $inject, z } from "alepha";
import { $action } from "alepha/server";
import { $etag } from "alepha/server/etag";

import { ProjectAgentsReportService } from "../services/ProjectAgentsReportService.ts";

/**
 * The Reports Agents tab (#Q5977). It names machines and says why a job
 * failed, so it asks for the read the job list asks for beside `stats:read`.
 */
export class AgentsReportsController {
  protected readonly reports = $inject(ProjectAgentsReportService);
  protected readonly sections = $inject(ProjectReportRegistry);

  constructor() {
    this.sections.register(
      "agents",
      (id, query) => this.reports.report(id, query),
      "machine:read",
    );
  }

  getReportsAgents = $action({
    path: "/getReportsAgents/:id",
    method: "GET",
    use: [
      $etag({
        control: { private: true, maxAge: 60, staleWhileRevalidate: 300 },
      }),
      $ownsProject({ requires: "stats:read", param: "id" }),
      $ownsProject({ requires: "machine:read", param: "id" }),
    ],
    schema: {
      params: z.object({ id: z.integer() }),
      query: reportsQuerySchema,
      response: reportsAgentsSchema,
    },
    handler: ({ params, query }) => this.reports.report(params.id, query),
  });
}
