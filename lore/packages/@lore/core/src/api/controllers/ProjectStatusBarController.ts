import { $inject, z } from "alepha";
import { $action } from "alepha/server";

import { projectStatusBarSchema } from "../schemas/projectStatusBarSchema.ts";
import { $ownsProject } from "../security/$ownsProject.ts";
import { ProjectStatusBarService } from "../services/ProjectStatusBarService.ts";

/**
 * Serves the desktop project status bar (#Q5518) in a single lightweight read:
 * open repository pull requests, default agent quota, machines online/offline,
 * and latest quality coverage.
 */
export class ProjectStatusBarController {
  protected readonly service = $inject(ProjectStatusBarService);

  getProjectStatusBar = $action({
    use: [$ownsProject({ param: "projectId", requires: "project:read" })],
    method: "GET",
    path: "/projects/:projectId/status-bar",
    description:
      "Lightweight project status bar summary: open pull requests, default agent quota, machines online/offline, and latest quality coverage",
    schema: {
      params: z.object({ projectId: z.integer() }),
      response: projectStatusBarSchema,
    },
    handler: async ({ params, user }) =>
      this.service.get(params.projectId, user!),
  });
}
