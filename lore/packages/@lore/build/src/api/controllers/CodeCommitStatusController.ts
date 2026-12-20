import { $ownsProject } from "@lore/core/api";
import { $inject, z } from "alepha";
import { $action } from "alepha/server";

import { codeCommitStatusSchema } from "../schemas/codeCommitStatusSchema.ts";
import { codeCommitStatusSetSchema } from "../schemas/codeCommitStatusSetSchema.ts";
import { CodeCommitStatusService } from "../services/CodeCommitStatusService.ts";
import { CodeReadAccess } from "../services/CodeReadAccess.ts";

/**
 * Commit statuses of a Lore Git repository (#Q5442, kept by #Q5778 when the
 * pull requests went). Reading gates on `code:read`, writing on `code:write`
 * (Member default).
 */
export class CodeCommitStatusController {
  protected readonly access = $inject(CodeReadAccess);
  protected readonly statuses = $inject(CodeCommitStatusService);

  protected readonly statusParams = z.object({
    projectId: z.integer(),
    sha: z.text({ minLength: 40, maxLength: 40 }),
  });

  listCodeCommitStatuses = $action({
    use: [$ownsProject({ param: "projectId", requires: "code:read" })],
    method: "GET",
    path: "/projects/:projectId/code/statuses/:sha",
    description: "List commit statuses recorded for a commit sha.",
    schema: {
      params: this.statusParams,
      response: z.object({ statuses: z.array(codeCommitStatusSchema) }),
    },
    handler: async ({ params, user }) => {
      const repo = await this.access.repository(params.projectId, user);
      return {
        statuses: await this.statuses.listStatuses(repo, params.sha),
      };
    },
  });

  setCodeCommitStatus = $action({
    use: [
      $ownsProject({
        param: "projectId",
        requires: "code:write",
        capability: { key: "build", action: "set a commit status" },
      }),
    ],
    method: "POST",
    path: "/projects/:projectId/code/statuses/:sha",
    description: "Create or update a commit status for a commit sha.",
    schema: {
      params: this.statusParams,
      body: codeCommitStatusSetSchema,
      response: codeCommitStatusSchema,
    },
    handler: async ({ params, body, user }) => {
      const repo = await this.access.repository(params.projectId, user);
      return this.statuses.setStatus(repo, params.sha, user, body);
    },
  });
}
