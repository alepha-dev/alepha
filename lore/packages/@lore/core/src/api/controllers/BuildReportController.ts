import { $inject, z } from "alepha";
import { $action } from "alepha/server";

import { buildReportPushSchema } from "../schemas/buildReportPushSchema.ts";
import { buildReportSchema } from "../schemas/buildReportSchema.ts";
import { $ownsProject } from "../security/$ownsProject.ts";
import { BuildReportService } from "../services/BuildReportService.ts";

/**
 * Where `lore build push` sends what `alepha verify --report` measured
 * (#Q6817).
 *
 * ⚠️ The action's name is the wire contract: an older CLI finds it by that
 * name in `/api/_links`.
 */
export class BuildReportController {
  protected readonly reports = $inject(BuildReportService);

  /**
   * ⚠️ Accepted whatever the project's capabilities say, as a quality push
   * is: a switch in the UI never turns a build red.
   */
  pushBuildReport = $action({
    use: [$ownsProject({ param: "projectId", requires: "quality:push" })],
    method: "POST",
    path: "/projects/:projectId/build/reports",
    description:
      "Record the step durations and build sizes of one verified commit.",
    schema: {
      params: z.object({ projectId: z.integer() }),
      body: buildReportPushSchema,
      response: buildReportSchema,
    },
    handler: async ({ params, body, user }) =>
      this.reports.resource(
        await this.reports.record(params.projectId, body, user),
      ),
  });
}
