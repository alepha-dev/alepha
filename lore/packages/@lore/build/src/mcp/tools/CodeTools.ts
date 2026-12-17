import { ProjectTools } from "@lore/core/mcp";
import { $inject } from "alepha";
import { $tool } from "alepha/mcp";

import { GitRepositoryController } from "../../api/controllers/GitRepositoryController.ts";
import { gitRepositorySchema } from "../../api/schemas/gitRepositorySchema.ts";
import {
  codeRepoCreateParamsSchema,
  codeRepoDeleteParamsSchema,
  codeRepoDeleteResultSchema,
  codeRepoListParamsSchema,
  codeRepoListResultSchema,
} from "../schemas/codeSchemas.ts";

/**
 * Hosted git repository MCP tools (#Q3934, #Q5377), matching
 * `lore code repo list|create|delete` 1:1.
 */
export class CodeTools {
  protected readonly repositories = $inject(GitRepositoryController);
  protected readonly projects = $inject(ProjectTools);

  code_repo_list = $tool({
    title: "List git repositories",
    description:
      "The project's git repositories hosted on Lore, each with its clone URL (`/<project>/<repo>.git`, or `/<project>.git` for the one named like the project). Clone with `lore clone <project>[/<repo>]`, which installs the credential helper. Needs `code:read`.",
    annotations: { readOnlyHint: true, idempotentHint: true },
    schema: {
      params: codeRepoListParamsSchema,
      result: codeRepoListResultSchema,
    },
    handler: async ({ params }) => {
      const projectId = await this.projects.resolveProjectId(
        params.project,
        params.project_name,
      );
      return this.repositories.listGitRepositories({
        params: { projectId },
        query: {},
      });
    },
  });

  code_repo_create = $tool({
    title: "Create a git repository",
    description:
      "Create an empty git repository in the project (Build must be on). Needs `code:admin`, which no MCP token carries: over MCP it answers 403, and `lore code repo create` with a `lore login` (as a project Admin) or an API key creates it.",
    annotations: { readOnlyHint: false, idempotentHint: false },
    schema: {
      params: codeRepoCreateParamsSchema,
      result: gitRepositorySchema,
    },
    handler: async ({ params }) => {
      const projectId = await this.projects.resolveProjectId(
        params.project,
        params.project_name,
      );
      return this.repositories.createGitRepository({
        params: { projectId },
        body: {
          slug: params.slug,
          ...(params.default_branch
            ? { defaultBranch: params.default_branch }
            : {}),
        },
      });
    },
  });

  code_repo_delete = $tool({
    title: "Delete a git repository",
    description:
      "Delete a git repository and everything in it, for good. Needs `code:admin`, which no MCP token carries: over MCP it answers 403, and `lore code repo delete` with a `lore login` (as a project Admin) or an API key deletes it.",
    annotations: { readOnlyHint: false, destructiveHint: true },
    schema: {
      params: codeRepoDeleteParamsSchema,
      result: codeRepoDeleteResultSchema,
    },
    handler: async ({ params }) => {
      const projectId = await this.projects.resolveProjectId(
        params.project,
        params.project_name,
      );
      return this.repositories.deleteGitRepository({
        params: { projectId, slug: params.slug },
      });
    },
  });
}
