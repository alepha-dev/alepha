import { $inject, z } from "alepha";
import { $tool } from "alepha/mcp";

import { ProjectGitHubController } from "../../api/controllers/ProjectGitHubController.ts";
import { PullRequestController } from "../../api/controllers/PullRequestController.ts";
import { projectGitHubStatusSchema } from "../../api/schemas/projectGitHubStatusSchema.ts";
import { pullRequestStateSchema } from "../../api/schemas/pullRequestStateSchema.ts";
import { projectParamsSchema } from "../schemas/projectParamsSchema.ts";
import { ProjectTools } from "./ProjectTools.ts";

/**
 * A project's GitHub repository over MCP (#Q4362), on the actions the
 * settings card calls: never more than `lore github` does. A repository is
 * connected through a code account since #Q5298 (`repo_connect`); the
 * GitHub App is installed as one from Settings > Accounts or
 * `lore account create --provider github`, never over MCP.
 */
export class GitHubTools {
  protected readonly github = $inject(ProjectGitHubController);
  protected readonly projects = $inject(ProjectTools);
  protected readonly pullRequests = $inject(PullRequestController);

  github_status = $tool({
    title: "Read GitHub connection",
    description:
      "Whether this Lore instance offers GitHub (`available`), and the repository the project is connected to: owner/name, its numeric id, the installation, the default branch, who connected it, and when and why it was disconnected if it was.",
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
      return await this.github.getProjectGitHub({ params: { projectId } });
    },
  });

  github_disconnect = $tool({
    title: "Disconnect GitHub",
    description:
      "Disconnect the project's GitHub repository (needs project:update). Its links keep working; events and agent job tokens stop.",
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
      return await this.github.disconnectProjectGitHub({
        params: { projectId },
      });
    },
  });

  pull_request_trust = $tool({
    title: "Trust a pull request",
    description:
      "Trust a pull request from outside the team (its author lacks write on the repository), by its number, so prompt triggers act on it: until then its events notify but start no agent job. Needs quest:update. Read what it changes first: trusting lets an agent act on text a stranger wrote.",
    annotations: { readOnlyHint: false, idempotentHint: true },
    schema: {
      params: projectParamsSchema
        .extend({
          number: z.integer().min(1).describe("The pull request's number."),
        })
        .strict(),
      result: pullRequestStateSchema,
    },
    handler: async ({ params }) => {
      const projectId = await this.projects.resolveProjectId(
        params.project,
        params.project_name,
      );
      return await this.pullRequests.trustPullRequest({
        params: { projectId, number: params.number },
      });
    },
  });
}
