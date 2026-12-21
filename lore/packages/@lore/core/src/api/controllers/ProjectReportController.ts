import { $inject, z } from "alepha";
import { $action, ForbiddenError } from "alepha/server";

import { reportsQuerySchema } from "../schemas/reportsQuerySchema.ts";
import { $ownsProject } from "../security/$ownsProject.ts";
import { ProjectReportRegistry } from "../services/ProjectReportRegistry.ts";
import { ProjectSecurityService } from "../services/ProjectSecurityService.ts";

/**
 * One Reports section by name, for `project_report` and `lore project report`
 * (#Q3015): what the tab shows, and behind the same permission.
 */
export class ProjectReportController {
  protected readonly reports = $inject(ProjectReportRegistry);
  protected readonly security = $inject(ProjectSecurityService);

  getProjectReport = $action({
    path: "/getProjectReport/:id/:section",
    method: "GET",
    use: [$ownsProject({ requires: "stats:read", param: "id" })],
    schema: {
      params: z.object({ id: z.integer(), section: z.text() }),
      query: reportsQuerySchema,
      response: z.record(z.text(), z.any()),
    },
    handler: async ({ params, query, user }) => {
      const requires = this.reports.requires(params.section);
      if (
        requires &&
        !(await this.security.holds(params.id, user.id, requires))
      ) {
        throw new ForbiddenError(
          `The '${params.section}' section needs the '${requires}' permission`,
        );
      }
      return await this.reports.read(params.section, params.id, query);
    },
  });
}
