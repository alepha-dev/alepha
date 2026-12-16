import { $inject, z } from "alepha";
import { $secure } from "alepha/security";
import { $action } from "alepha/server";

import { githubConnectCallbackBodySchema } from "../schemas/githubConnectCallbackBodySchema.ts";
import { githubConnectCallbackResultSchema } from "../schemas/githubConnectCallbackResultSchema.ts";
import { githubInstallLinkSchema } from "../schemas/githubInstallLinkSchema.ts";
import { projectGitHubStatusSchema } from "../schemas/projectGitHubStatusSchema.ts";
import { $ownsProject } from "../security/$ownsProject.ts";
import { GitHubCodeAccounts } from "../services/GitHubCodeAccounts.ts";
import { ProjectRepositoryService } from "../services/ProjectRepositoryService.ts";

/**
 * A project's GitHub repository (#Q4362, epic #E177): read with
 * `project:read`, disconnected with `project:update`, the permission that
 * edits the repository URL. A repository is connected only through a code
 * account (`CodeRepositoryController`, #Q5298); the App is installed here as
 * one. The install callback is not project-scoped by its path: its state
 * names the project and the member, and the service checks the permission
 * again.
 */
export class ProjectGitHubController {
  protected readonly service = $inject(ProjectRepositoryService);
  protected readonly codeAccounts = $inject(GitHubCodeAccounts);

  getProjectGitHub = $action({
    use: [$ownsProject({ param: "projectId", requires: "project:read" })],
    method: "GET",
    path: "/projects/:projectId/github",
    description:
      "Whether the instance offers GitHub, and the repository the project is connected to",
    schema: {
      params: z.object({ projectId: z.integer() }),
      response: projectGitHubStatusSchema,
    },
    handler: async ({ params }) => await this.service.status(params.projectId),
  });

  getProjectGitHubAccountInstallLink = $action({
    use: [
      $ownsProject({
        param: "projectId",
        requires: GitHubCodeAccounts.PERMISSION,
      }),
    ],
    method: "POST",
    path: "/projects/:projectId/github/account-install",
    description:
      "The GitHub App's install and authorization pages that add GitHub code accounts to this project, one per installation the member proves they reach, valid ten minutes",
    schema: {
      params: z.object({ projectId: z.integer() }),
      response: githubInstallLinkSchema,
    },
    handler: async ({ params, user }) =>
      await this.codeAccounts.installLink(params.projectId, user!.id),
  });

  completeGitHubInstall = $action({
    use: [$secure()],
    method: "POST",
    path: "/github/connect",
    description:
      "GitHub's return after an install or an authorization: the GitHub code accounts it proves",
    schema: {
      body: githubConnectCallbackBodySchema,
      response: githubConnectCallbackResultSchema,
    },
    handler: async ({ body, user }) => await this.service.callback(user!, body),
  });

  disconnectProjectGitHub = $action({
    use: [$ownsProject({ param: "projectId", requires: "project:update" })],
    method: "POST",
    path: "/projects/:projectId/github/disconnect",
    description: "Disconnect the project's GitHub repository",
    schema: {
      params: z.object({ projectId: z.integer() }),
      response: projectGitHubStatusSchema,
    },
    handler: async ({ params, user }) =>
      await this.service.disconnect(params.projectId, user),
  });
}
