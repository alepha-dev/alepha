import { $ownsProject } from "@lore/core/api";
import { $inject, z } from "alepha";
import { $action } from "alepha/server";

import { gitRepositoryCreateSchema } from "../schemas/gitRepositoryCreateSchema.ts";
import { gitRepositorySchema } from "../schemas/gitRepositorySchema.ts";
import { gitRepositorySlugSchema } from "../schemas/gitRepositorySlugSchema.ts";
import { GitRepositoryService } from "../services/GitRepositoryService.ts";

/**
 * A project's Lore-hosted git repositories over the API (#E162, #E219):
 * called by `lore code repo list|create|delete` and the `code_repo_*` MCP tools.
 *
 * Named `GitRepositoryController` (`listGitRepositories`, `createGitRepository`,
 * `deleteGitRepository`) so it does not collide with `@lore/core`'s
 * `CodeRepositoryController` (external forge connections).
 */
export class GitRepositoryController {
  protected readonly repositories = $inject(GitRepositoryService);

  protected readGate = () =>
    $ownsProject({ param: "projectId", requires: "code:read" });

  protected adminGate = (action: string) =>
    $ownsProject({
      param: "projectId",
      requires: "code:admin",
      capability: { key: "build", action },
    });

  listGitRepositories = $action({
    use: [this.readGate()],
    method: "GET",
    path: "/projects/:projectId/code/repos",
    description:
      "The project's Lore-hosted git repositories, with their clone URLs.",
    schema: {
      params: z.object({ projectId: z.integer() }),
      response: z.object({ repositories: z.array(gitRepositorySchema) }),
    },
    handler: async ({ params, url }) => {
      await this.repositories.assertBuildEnabled(params.projectId);
      const base = this.repositories.baseUrl(url);
      const rows = await this.repositories.list(params.projectId);
      return {
        repositories: await Promise.all(
          rows.map((row) => this.repositories.toResource(row, base)),
        ),
      };
    },
  });

  createGitRepository = $action({
    use: [this.adminGate("create a repository")],
    method: "POST",
    path: "/projects/:projectId/code/repos",
    description: "Create an empty git repository in the project.",
    schema: {
      params: z.object({ projectId: z.integer() }),
      body: gitRepositoryCreateSchema,
      response: gitRepositorySchema,
    },
    handler: async ({ params, body, user, url }) => {
      const row = await this.repositories.create({
        projectId: params.projectId,
        slug: body.slug,
        defaultBranch: body.defaultBranch,
        createdBy: user?.id,
      });
      return this.repositories.toResource(row, this.repositories.baseUrl(url));
    },
  });

  deleteGitRepository = $action({
    use: [this.adminGate("delete a repository")],
    method: "DELETE",
    path: "/projects/:projectId/code/repos/:slug",
    description:
      "Delete a git repository and everything in it. Needs code:admin: a project Admin's lore login, signed-in session or API key. An MCP token never holds it.",
    schema: {
      params: z.object({
        projectId: z.integer(),
        slug: gitRepositorySlugSchema,
      }),
      response: z.object({ ok: z.boolean() }),
    },
    handler: async ({ params }) => {
      await this.repositories.delete(params.projectId, params.slug);
      return { ok: true };
    },
  });
}
