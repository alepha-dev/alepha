import { $ownsProject } from "@lore/core/api";
import { $inject, z } from "alepha";
import { $action } from "alepha/server";

import { jobPingResourceSchema } from "../schemas/jobPingResourceSchema.ts";
import { jobPingSetBodySchema } from "../schemas/jobPingSetBodySchema.ts";
import { JobPingService } from "../services/JobPingService.ts";

/**
 * "Notify me when it's done" on one agent job (#Q5897): the caller's own
 * pings only. `machine:read`, as the job's end event asks; a project channel
 * asks `subscription:manage` too, in the service.
 */
export class JobPingController {
  protected readonly pings = $inject(JobPingService);
  protected readonly gate = $ownsProject({
    param: "projectId",
    capability: "prompts",
    requires: "machine:read",
  });

  listJobPings = $action({
    use: [this.gate],
    method: "GET",
    path: "/projects/:projectId/job-pings",
    schema: {
      params: z.object({ projectId: z.integer() }),
      response: z.object({ items: z.array(jobPingResourceSchema) }),
    },
    handler: async ({ params, user }) => ({
      items: await this.pings.list(params.projectId, user!),
    }),
  });

  setJobPing = $action({
    use: [this.gate],
    method: "PUT",
    path: "/projects/:projectId/job-pings/:jobId",
    schema: {
      params: z.object({ projectId: z.integer(), jobId: z.uuid() }),
      body: jobPingSetBodySchema,
      response: z.object({ items: z.array(jobPingResourceSchema) }),
    },
    handler: async ({ params, body, user }) => {
      await this.pings.set(params.projectId, params.jobId, user!, body);
      return { items: await this.pings.list(params.projectId, user!) };
    },
  });
}
