import { $inject, z } from "alepha";
import { $repository } from "alepha/orm";
import { $action } from "alepha/server";

import { projects } from "../entities/projects.ts";
import { ProjectExportJobs } from "../jobs/ProjectExportJobs.ts";
import { projectExportSchema } from "../schemas/projectExportSchema.ts";
import { projectExportStartSchema } from "../schemas/projectExportStartSchema.ts";
import { $ownsProject } from "../security/$ownsProject.ts";
import { ProjectExportService } from "../services/ProjectExportService.ts";

/**
 * A project's quests, epics and folios on their way out, as a Markdown
 * bundle or a quest CSV (#E198). Starting one answers at once, pending; a
 * job builds it; its requester reads its status and downloads it for a day.
 *
 * The gate here is membership; what each kind needs on top (its capability,
 * its permission) is checked by `ProjectExportService.create`.
 */
export class ProjectExportController {
  protected readonly exports = $inject(ProjectExportService);
  protected readonly jobs = $inject(ProjectExportJobs);
  protected readonly projects = $repository(projects);

  startProjectExport = $action({
    method: "POST",
    path: "/projects/:id/exports",
    use: [$ownsProject({ requires: "project:read", param: "id" })],
    description:
      "Start an export of a project's quests, epics and folios, as a zip of Markdown files with YAML frontmatter and a manifest.json, or the quests alone as CSV. No kind means every kind the project has on and the caller may read. Answers at once, pending; read it back with getProjectExport.",
    schema: {
      params: z.object({ id: z.integer() }),
      body: projectExportStartSchema,
      response: projectExportSchema,
    },
    handler: async ({ params, body, user }) => {
      const row = await this.exports.create(user, params.id, body);
      await this.jobs.build.push({ exportId: row.id });
      return this.exports.resource(
        await this.exports.get(user, params.id, row.id),
        await this.project(params.id),
      );
    },
  });

  getProjectExport = $action({
    method: "GET",
    path: "/projects/:id/exports/:exportId",
    use: [$ownsProject({ requires: "project:read", param: "id" })],
    description:
      "One export the caller started: pending, ready with its download link and manifest, or failed with why.",
    schema: {
      params: z.object({ id: z.integer(), exportId: z.uuid() }),
      response: projectExportSchema,
    },
    handler: async ({ params, user }) =>
      this.exports.resource(
        await this.exports.get(user, params.id, params.exportId),
        await this.project(params.id),
      ),
  });

  listProjectExports = $action({
    method: "GET",
    path: "/projects/:id/exports",
    use: [$ownsProject({ requires: "project:read", param: "id" })],
    description:
      "The exports the caller started in this project and that have not expired, newest first.",
    schema: {
      params: z.object({ id: z.integer() }),
      response: z.array(projectExportSchema),
    },
    handler: async ({ params, user }) => {
      const project = await this.project(params.id);
      return (await this.exports.list(user, params.id)).map((row) =>
        this.exports.resource(row, project),
      );
    },
  });

  downloadProjectExport = $action({
    method: "GET",
    path: "/projects/:id/exports/:exportId/download",
    use: [$ownsProject({ requires: "project:read", param: "id" })],
    description:
      "Download an export the caller started, once ready and until it expires.",
    schema: {
      params: z.object({ id: z.integer(), exportId: z.uuid() }),
      response: z.file(),
    },
    handler: async ({ params, user }) =>
      this.exports.download(user, params.id, params.exportId),
  });

  protected async project(id: number) {
    return await this.projects.getOne({ where: { id: { eq: id } } });
  }
}
