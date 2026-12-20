import { ProjectTools } from "@lore/core/mcp";
import { $inject, z } from "alepha";
import { $tool } from "alepha/mcp";

import { CodeCommitStatusController } from "../../api/controllers/CodeCommitStatusController.ts";
import { codeStatusSetParamsSchema } from "../schemas/codeStatusSchemas.ts";

/**
 * Commit statuses over MCP (#Q5444, kept by #Q5778 when the pull request
 * tools went).
 */
export class CodeStatusTools {
  protected readonly statuses = $inject(CodeCommitStatusController);
  protected readonly projects = $inject(ProjectTools);

  protected readonly anything = z.record(z.text(), z.any());

  code_status_set = $tool({
    title: "Set a commit status",
    description:
      "Upsert a commit check status (`pending`, `passing`, `failing`) on a 40-char commit sha. Refused under agent job keys and chat sessions. `lore code status <sha>`.",
    annotations: { readOnlyHint: false, idempotentHint: true },
    schema: { params: codeStatusSetParamsSchema, result: this.anything },
    handler: async ({ params }) => {
      const projectId = await this.projects.resolveProjectId(
        params.project,
        params.project_name,
      );
      return (await this.statuses.setCodeCommitStatus({
        params: { projectId, sha: params.sha },
        body: {
          context: params.context,
          state: params.state,
          ...(params.description !== undefined
            ? { description: params.description }
            : {}),
          ...(params.targetUrl !== undefined
            ? { targetUrl: params.targetUrl }
            : {}),
        },
      })) as any;
    },
  });
}
