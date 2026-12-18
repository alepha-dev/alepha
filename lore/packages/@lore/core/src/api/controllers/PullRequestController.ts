import { $inject, z } from "alepha";
import { $action } from "alepha/server";

import { pullRequestCarrierSchema } from "../schemas/pullRequestCarrierSchema.ts";
import { pullRequestStateSchema } from "../schemas/pullRequestStateSchema.ts";
import { $ownsProject } from "../security/$ownsProject.ts";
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
}
