import { $inject, z } from "alepha";
import { $tool } from "alepha/mcp";

import { CodeRepositoryController } from "../../api/controllers/CodeRepositoryController.ts";
import { codeConnectResultSchema } from "../../api/schemas/codeConnectResultSchema.ts";
import { codeProviderSchema } from "../../api/schemas/codeProviderSchema.ts";
import { codeRepositorySchema } from "../../api/schemas/codeRepositorySchema.ts";
import { projectGitHubStatusSchema } from "../../api/schemas/projectGitHubStatusSchema.ts";
import { projectParamsSchema } from "../schemas/projectParamsSchema.ts";
import { ProjectTools } from "./ProjectTools.ts";

const ACCOUNT = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .optional()
  .describe(
    "The code account, by name or id: a GitHub or GitLab account the project holds, its own or lent (account_list shows them). Omit when using provider: lore.",
  );

const PROVIDER = codeProviderSchema
  .optional()
  .describe(
    'Code forge provider: use "lore" to select a Lore-hosted git repository without a code account.',
  );

/**
 * A project's repository on any forge over MCP (#Q4972, epic #E208), the
 * `lore repo` commands' twins: never more than they do. `github_*` stays
 * for GitHub's own install flow.
 */
export class RepoTools {
  protected readonly code = $inject(CodeRepositoryController);
  protected readonly projects = $inject(ProjectTools);

  repo_status = $tool({
    title: "Read the connected repository",
    description:
      "The repository the project is connected to, on GitHub or GitLab: its forge (`codeProvider`), address (`baseUrl`), full path, default branch, the code account it connects through, who connected it, and when and why it was disconnected if it was. `available` says whether this instance offers GitHub.",
    annotations: { readOnlyHint: true, idempotentHint: true },
    schema: {
      params: projectParamsSchema.strict(),
      result: projectGitHubStatusSchema,
    },
    handler: async ({ params }) => {
      const projectId = await this.projects.resolveProjectId(
        params.project,
        params.project_name,
      );
      return await this.code.getCodeRepository({ params: { projectId } });
    },
  });

  repo_repositories = $tool({
    title: "List an account's repositories",
    description:
      'The repositories a code account (or provider "lore") can push to, at most 200, filtered by `search` on the full path (needs project:update).',
    annotations: { readOnlyHint: true, idempotentHint: true },
    schema: {
      params: projectParamsSchema
        .extend({
          account: ACCOUNT,
          provider: PROVIDER,
          search: z
            .string()
            .trim()
            .max(200)
            .optional()
            .describe("Part of the repository's full path."),
        })
        .strict(),
      result: z.object({ repositories: z.array(codeRepositorySchema) }),
    },
    handler: async ({ params }) => {
      const projectId = await this.projects.resolveProjectId(
        params.project,
        params.project_name,
      );
      return {
        repositories: await this.code.listCodeRepositories({
          params: { projectId },
          query: {
            ...(params.account ? { account: params.account } : {}),
            ...(params.provider ? { provider: params.provider } : {}),
            ...(params.search ? { search: params.search } : {}),
          },
        }),
      };
    },
  });

  repo_connect = $tool({
    title: "Connect a repository",
    description:
      'Connect the project to a repository through a GitHub or GitLab code account it holds, or through `provider: "lore"` for the project\'s Lore-hosted git repository (needs project:update). Name the repository by its full path or numeric id (optional for `provider: "lore"`). On GitLab Lore writes its webhook there; when the token may not, `webhook.secret` is shown this once, to add by hand. A repository belongs to at most one project.',
    annotations: { readOnlyHint: false, idempotentHint: true },
    schema: {
      params: projectParamsSchema
        .extend({
          account: ACCOUNT,
          provider: PROVIDER,
          repo: z
            .string()
            .trim()
            .min(1)
            .max(1000)
            .optional()
            .describe(
              'The repository\'s full path, or its numeric id (optional when `provider` is `"lore"`).',
            ),
        })
        .strict(),
      result: codeConnectResultSchema,
    },
    handler: async ({ params }) => {
      const projectId = await this.projects.resolveProjectId(
        params.project,
        params.project_name,
      );
      const id =
        params.repo && /^\d+$/.test(params.repo)
          ? Number(params.repo)
          : undefined;
      return await this.code.connectCodeRepository({
        params: { projectId },
        body: {
          ...(params.account ? { account: params.account } : {}),
          ...(params.provider ? { provider: params.provider } : {}),
          ...(id !== undefined
            ? { repositoryId: id }
            : params.repo
              ? { fullPath: params.repo }
              : {}),
        },
      });
    },
  });

  repo_disconnect = $tool({
    title: "Disconnect the repository",
    description:
      "Disconnect the project's repository, on GitHub or GitLab (needs project:update). Its links keep working; events and agent job tokens stop, and on GitLab Lore removes its webhook.",
    annotations: { readOnlyHint: false, destructiveHint: true },
    schema: {
      params: projectParamsSchema.strict(),
      result: projectGitHubStatusSchema,
    },
    handler: async ({ params }) => {
      const projectId = await this.projects.resolveProjectId(
        params.project,
        params.project_name,
      );
      return await this.code.disconnectCodeRepository({
        params: { projectId },
      });
    },
  });
}
