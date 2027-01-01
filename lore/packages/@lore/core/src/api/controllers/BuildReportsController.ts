import { $inject, z } from "alepha";
import { $action } from "alepha/server";
import { $etag } from "alepha/server/etag";

import { reportsBuildSchema } from "../schemas/reportsBuildSchema.ts";
import { reportsQuerySchema } from "../schemas/reportsQuerySchema.ts";
import { $ownsProject } from "../security/$ownsProject.ts";
import { ProjectBuildReportService } from "../services/ProjectBuildReportService.ts";
import { ProjectReportRegistry } from "../services/ProjectReportRegistry.ts";

/**
 * The Reports Build tab (#Q6818): what each app weighs and how long the
 * verification takes, read from the reports `lore build push` sends.
 */
export class BuildReportsController {
  protected readonly reports = $inject(ProjectBuildReportService);
  protected readonly sections = $inject(ProjectReportRegistry);

  constructor() {
    this.sections.register("build", (id, query) =>
      this.reports.report(id, query),
    );
  }

  getReportsBuild = $action({
    path: "/getReportsBuild/:id",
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
      response: reportsBuildSchema,
    },
    handler: ({ params, query }) => this.reports.report(params.id, query),
  });
}
