import { $ownsProject } from "@lore/core/api";
import { $inject, z } from "alepha";
import { $action } from "alepha/server";

import { CodeDependencyJobs } from "../jobs/CodeDependencyJobs.ts";
import { codeDependenciesSchema } from "../schemas/codeDependenciesSchema.ts";
import { codeDependencyReleasesSchema } from "../schemas/codeDependencyReleasesSchema.ts";
import { CodeDependencyService } from "../services/CodeDependencyService.ts";
import { CodeReadAccess } from "../services/CodeReadAccess.ts";

/**
 * The Dependencies tab's calls (#E270), behind the gate of every other code
 * read: `code:read`, then `CodeReadAccess`.
 */
export class CodeDependencyController {
  protected readonly access = $inject(CodeReadAccess);
  protected readonly dependencies = $inject(CodeDependencyService);
  protected readonly jobs = $inject(CodeDependencyJobs);

  protected readonly repoParams = z.object({
    projectId: z.integer(),
  });

  getCodeDependencies = $action({
    use: [$ownsProject({ param: "projectId", requires: "code:read" })],
    method: "GET",
    path: "/projects/:projectId/code/dependencies",
    description:
      "The packages the default branch depends on, and how far each is behind npm.",
    schema: {
      params: this.repoParams,
      response: codeDependenciesSchema,
    },
    handler: async ({ params, user }) => {
      const row = await this.access.repository(params.projectId, user);
      const { resource, owed } = await this.dependencies.read(row);
      if (owed) await this.jobs.start(row.id);
      return resource;
    },
  });

  getCodeDependencyReleases = $action({
    use: [$ownsProject({ param: "projectId", requires: "code:read" })],
    method: "GET",
    path: "/projects/:projectId/code/dependencies/releases",
    description:
      "The releases one of the repository's packages is behind by, newest first.",
    schema: {
      params: this.repoParams,
      query: z.object({
        name: z.text({ maxLength: 214 }),
        installed: z.text({ maxLength: 128 }),
      }),
      response: codeDependencyReleasesSchema,
    },
    handler: async ({ params, query, user }) => {
      const row = await this.access.repository(params.projectId, user);
      return this.dependencies.releases(row, query.name, query.installed);
    },
  });

  /**
   * `code:read`, though a POST: it changes nothing in the repository, and
   * how often it reaches npm is bounded (`CodeDependencyService.request`).
   */
  checkCodeDependencies = $action({
    use: [
      $ownsProject({
        param: "projectId",
        requires: "code:read",
        capability: { key: "build", action: "check dependencies" },
      }),
    ],
    method: "POST",
    path: "/projects/:projectId/code/dependencies/check",
    description:
      "Asks npm again about the repository's packages, at most once every five minutes.",
    schema: {
      params: this.repoParams,
      response: z.object({
        /**
         * False when the last request is too recent for another.
         */
        requested: z.boolean(),
      }),
    },
    handler: async ({ params, user }) => {
      const row = await this.access.repository(params.projectId, user);
      const requested = await this.dependencies.request(row.id);
      if (requested) await this.jobs.start(row.id);
      return { requested };
    },
  });
}
