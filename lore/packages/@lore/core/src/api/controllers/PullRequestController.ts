import { $inject, z } from "alepha";
import { $action, NotFoundError } from "alepha/server";

import { pullRequestCarrierSchema } from "../schemas/pullRequestCarrierSchema.ts";
import { pullRequestRefSchema } from "../schemas/pullRequestRefSchema.ts";
import { pullRequestStateSchema } from "../schemas/pullRequestStateSchema.ts";
import { $ownsProject } from "../security/$ownsProject.ts";
import { ProjectRepositoryService } from "../services/ProjectRepositoryService.ts";
import { ProjectSecurityService } from "../services/ProjectSecurityService.ts";
import { PullRequestCarrierRegistry } from "../services/PullRequestCarrierRegistry.ts";
import { PullRequestStateService } from "../services/PullRequestStateService.ts";

/**
 * Pull requests' forge state and linked carriers, as Lore keeps them (#Q4367,
 * #Q5445): read beside the records a quest, epic, or pull request carries,
 * never fetched from an external forge on read.
 */
export class PullRequestController {
  protected readonly states = $inject(PullRequestStateService);
  protected readonly carriers = $inject(PullRequestCarrierRegistry);
  protected readonly repositories = $inject(ProjectRepositoryService);
  protected readonly security = $inject(ProjectSecurityService);

  protected async canReadPullRequests(
    projectId: number,
    userId: string | undefined,
  ): Promise<boolean> {
    const connection = await this.repositories.latestOf(projectId);
    if (!connection) return false;
    if (connection.codeProvider !== "lore") return true;
    if (!userId) return false;
    return this.security.holds(projectId, userId, "code:read");
  }

  getPullRequestStates = $action({
    use: [$ownsProject({ param: "projectId", requires: "project:read" })],
    method: "POST",
    path: "/projects/:projectId/pull-requests/states",
    description:
      "The forge state of pull requests a quest or an epic records, by URL: open, draft, merged or closed, checks and review. A URL of another repository, or of an unconnected project, answers nothing",
    schema: {
      params: z.object({ projectId: z.integer() }),
      body: z.object({ urls: z.array(z.string().max(500)).max(50) }),
      response: z.object({ items: z.array(pullRequestStateSchema) }),
    },
    handler: async ({ params, body }) => ({
      items: await this.states.statesFor(params.projectId, body.urls),
    }),
  });

  getPullRequestCarriers = $action({
    use: [$ownsProject({ param: "projectId", requires: "project:read" })],
    method: "POST",
    path: "/projects/:projectId/pull-requests/carriers",
    description:
      "The quests and epics of a project linked to each pull request URL, open and completed alike.",
    schema: {
      params: z.object({ projectId: z.integer() }),
      body: z.object({ urls: z.array(z.string().max(500)).max(50) }),
      response: z.object({ items: z.array(pullRequestCarrierSchema) }),
    },
    handler: async ({ params, body }) => ({
      items: await this.carriers.carriersFor(params.projectId, body.urls),
    }),
  });

  listPullRequestRefs = $action({
    use: [$ownsProject({ param: "projectId", requires: "project:read" })],
    method: "GET",
    path: "/projects/:projectId/pull-requests/refs",
    description:
      "Compact pull request references for the project's connected repository: either the specific numbers cited in a body or the 100 most recently updated for the [[ picker.",
    schema: {
      params: z.object({ projectId: z.integer() }),
      query: z.object({
        numbers: z.string().max(4000).optional(),
      }),
      response: z.array(pullRequestRefSchema),
    },
    handler: async ({ params, query, user }) => {
      if (!(await this.canReadPullRequests(params.projectId, user?.id))) {
        return [];
      }
      const numbers = query.numbers
        ? query.numbers
            .split(",")
            .map((part) => Number.parseInt(part.trim(), 10))
            .filter((n) => Number.isFinite(n))
        : undefined;
      return this.states.listRefs(params.projectId, numbers);
    },
  });

  getPullRequestRef = $action({
    use: [$ownsProject({ param: "projectId", requires: "project:read" })],
    method: "GET",
    path: "/projects/:projectId/pull-requests/:number",
    description:
      "Read one pull request reference by number for the project's connected repository.",
    schema: {
      params: z.object({ projectId: z.integer(), number: z.integer() }),
      response: pullRequestRefSchema,
    },
    handler: async ({ params, user }) => {
      if (!(await this.canReadPullRequests(params.projectId, user?.id))) {
        throw new NotFoundError("Pull request not found");
      }
      return this.states.findRefByNumber(params.projectId, params.number);
    },
  });
}
