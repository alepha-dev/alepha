import { $ownsProject } from "@lore/core/api";
import { $inject, z } from "alepha";
import { $action } from "alepha/server";

import { agentRunBodySchema } from "../schemas/agentRunBodySchema.ts";
import { AgentRunService } from "../services/AgentRunService.ts";

/**
 * Free text run on the project's Agent host (#Q4674): `lore agent run` and
 * `agent_run`. Gated on `prompt:manage`, stricter than a saved prompt's run;
 * the service asks `machine:update` and `machine:read` too, and refuses a job's
 * key.
 */
export class AgentRunController {
  protected readonly service = $inject(AgentRunService);

  runAgent = $action({
    use: [
      $ownsProject({
        param: "projectId",
        capability: "prompts",
        requires: "prompt:manage",
      }),
    ],
    method: "POST",
    path: "/projects/:projectId/agent-runs",
    schema: {
      params: z.object({ projectId: z.integer() }),
      body: agentRunBodySchema,
      response: z.object({
        jobId: z.uuid(),
        roomId: z.uuid().optional(),
        /**
         * The job's page: absolute when `PUBLIC_URL` is set.
         */
        url: z.string(),
        /**
         * The machine that has the job, by slug, or why it still waits for
         * one (#E274).
         */
        machine: z.string().optional(),
        waits: z.string().optional(),
      }),
    },
    handler: ({ params, body, user }) =>
      this.service.run(params.projectId, user!, body),
  });
}
