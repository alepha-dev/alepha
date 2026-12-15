import { $inject, z } from "alepha";
import {
  $action,
  BadRequestError,
  readRawBody,
  UnauthorizedError,
} from "alepha/server";

import { codeConnectBodySchema } from "../schemas/codeConnectBodySchema.ts";
import { codeConnectResultSchema } from "../schemas/codeConnectResultSchema.ts";
import { codeRepositorySchema } from "../schemas/codeRepositorySchema.ts";
import { $ownsProject } from "../security/$ownsProject.ts";
import { GitLabDeliveryService } from "../services/GitLabDeliveryService.ts";
import { GitLabRepositoryService } from "../services/GitLabRepositoryService.ts";

/**
 * A project's repository through a code account (#Q4971, epic #E208): the
 * repositories an account reaches, the connect, and GitLab's routed
 * webhook. GitHub's own install flow stays on `ProjectGitHubController`.
 */
export class CodeRepositoryController {
  protected readonly gitlab = $inject(GitLabRepositoryService);
  protected readonly deliveries = $inject(GitLabDeliveryService);

  listCodeRepositories = $action({
    use: [$ownsProject({ param: "projectId", requires: "project:update" })],
    method: "GET",
    path: "/projects/:projectId/code/repositories",
    description:
      "The repositories a GitLab code account the project holds can push to",
    schema: {
      params: z.object({ projectId: z.integer() }),
      query: z.object({
        account: z.string().trim().min(1).max(64),
        search: z.string().trim().max(200).optional(),
      }),
      response: z.array(codeRepositorySchema),
    },
    handler: async ({ params, query }) =>
      await this.gitlab.repositoriesOf(
        params.projectId,
        query.account,
        query.search,
      ),
  });

  connectCodeRepository = $action({
    use: [$ownsProject({ param: "projectId", requires: "project:update" })],
    method: "POST",
    path: "/projects/:projectId/code/connect",
    description:
      "Connect the project to a GitLab repository through a code account it holds, and write Lore's webhook there",
    schema: {
      params: z.object({ projectId: z.integer() }),
      body: codeConnectBodySchema,
      response: codeConnectResultSchema,
    },
    handler: async ({ params, body, user }) => {
      if (body.repositoryId === undefined && !body.fullPath) {
        throw new BadRequestError(
          "Name the repository: repositoryId or fullPath",
        );
      }
      return await this.gitlab.connect(params.projectId, user!, body);
    },
  });

  /**
   * No body schema on purpose: the token is checked before the body is
   * read as anything but bytes.
   */
  receiveGitLabWebhook = $action({
    method: "POST",
    path: "/code/webhooks/gitlab/:hookId",
    group: "code",
    description:
      "GitLab webhook deliveries for one connected repository, carrying its secret in X-Gitlab-Token",
    schema: {
      params: z.object({ hookId: z.string().max(64) }),
      headers: z.object({
        "x-gitlab-token": z.string().optional(),
        "x-gitlab-event": z.string().optional(),
        "x-gitlab-event-uuid": z.string().optional(),
      }),
      response: z.object({ ok: z.boolean() }),
    },
    handler: async (request) => {
      // The token is checked before the body is read.
      const answer = await this.deliveries.receive({
        hookId: request.params.hookId,
        headers: request.headers,
        read: async () => (await readRawBody(request.raw)) ?? new Uint8Array(),
      });
      if (answer === "unauthorized") {
        throw new UnauthorizedError("Bad token");
      }
      if (answer === "invalid") {
        throw new BadRequestError("Missing X-Gitlab-Event");
      }
      request.reply.status = answer === "accepted" ? 202 : 200;
      return { ok: true };
    },
  });
}
