import { $inject, z } from "alepha";
import {
  $action,
  BadRequestError,
  readRawBody,
  UnauthorizedError,
} from "alepha/server";

import { codeConnectBodySchema } from "../schemas/codeConnectBodySchema.ts";
import { codeConnectResultSchema } from "../schemas/codeConnectResultSchema.ts";
import { codeProviderSchema } from "../schemas/codeProviderSchema.ts";
import { codeRepositorySchema } from "../schemas/codeRepositorySchema.ts";
import { projectGitHubStatusSchema } from "../schemas/projectGitHubStatusSchema.ts";
import { $ownsProject } from "../security/$ownsProject.ts";
import { CodeRepositoryService } from "../services/CodeRepositoryService.ts";
import { GitLabDeliveryService } from "../services/GitLabDeliveryService.ts";
import { ProjectRepositoryService } from "../services/ProjectRepositoryService.ts";

/**
 * A project's repository through a code account (#Q4971, #Q4972, epic
 * #E208), whatever its forge: its status, the repositories an account
 * reaches, the connect and the disconnect, and GitLab's routed webhook.
 * GitHub's own install flow stays on `ProjectGitHubController`.
 */
export class CodeRepositoryController {
  protected readonly code = $inject(CodeRepositoryService);
  protected readonly repositories = $inject(ProjectRepositoryService);
  protected readonly deliveries = $inject(GitLabDeliveryService);

  getCodeRepository = $action({
    use: [$ownsProject({ param: "projectId", requires: "project:read" })],
    method: "GET",
    path: "/projects/:projectId/code",
    description:
      "The repository the project is connected to, on GitHub or GitLab, and whether this instance offers GitHub",
    schema: {
      params: z.object({ projectId: z.integer() }),
      response: projectGitHubStatusSchema,
    },
    handler: async ({ params }) =>
      await this.repositories.status(params.projectId),
  });

  disconnectCodeRepository = $action({
    use: [$ownsProject({ param: "projectId", requires: "project:update" })],
    method: "POST",
    path: "/projects/:projectId/code/disconnect",
    description:
      "Disconnect the project's repository, on GitHub or GitLab: its links keep working, its events and job tokens stop",
    schema: {
      params: z.object({ projectId: z.integer() }),
      response: projectGitHubStatusSchema,
    },
    handler: async ({ params, user }) =>
      await this.repositories.disconnect(params.projectId, user),
  });

  listCodeRepositories = $action({
    use: [$ownsProject({ param: "projectId", requires: "project:update" })],
    method: "GET",
    path: "/projects/:projectId/code/repositories",
    description:
      "The repositories a code account (or an account-less forge such as lore) can push to",
    schema: {
      params: z.object({ projectId: z.integer() }),
      query: z.object({
        account: z.string().trim().min(1).max(64).optional(),
        provider: codeProviderSchema.optional(),
        search: z.string().trim().max(200).optional(),
      }),
      response: z.array(codeRepositorySchema),
    },
    handler: async ({ params, query, url }) =>
      await this.code.repositoriesOf(
        params.projectId,
        query.account,
        query.search,
        {
          ...(query.provider ? { provider: query.provider } : {}),
          baseUrl: url.origin,
        },
      ),
  });

  connectCodeRepository = $action({
    use: [$ownsProject({ param: "projectId", requires: "project:update" })],
    method: "POST",
    path: "/projects/:projectId/code/connect",
    description:
      "Connect the project to a repository through a code account or an account-less forge (provider: lore); on GitLab, write Lore's webhook there",
    schema: {
      params: z.object({ projectId: z.integer() }),
      body: codeConnectBodySchema,
      response: codeConnectResultSchema,
    },
    handler: async ({ params, body, user, url }) =>
      await this.code.connect(params.projectId, user!, body, {
        baseUrl: url.origin,
      }),
  });

  moveCodeRepositoryToLore = $action({
    use: [$ownsProject({ param: "projectId", requires: "project:update" })],
    method: "POST",
    path: "/projects/:projectId/code/move-to-lore",
    description:
      "Switch a project connected to GitHub or GitLab to its own Lore repository, once that repository holds the external default branch's tip",
    schema: {
      params: z.object({ projectId: z.integer() }),
      response: codeConnectResultSchema,
    },
    handler: async ({ params, user, url }) =>
      await this.code.moveToLore(params.projectId, user!, {
        baseUrl: url.origin,
      }),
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
    rules: {
      "security.open-write": {
        enabled: false,
        reason:
          "Verified by per-repository X-Gitlab-Token secret before reading the body in GitLabDeliveryService",
      },
    },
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
