import { $ownsProject, HostJobs } from "@lore/core/api";
import {
  agentHostStatusOf,
  hostJobToolSchema,
  projects,
} from "@lore/core/schemas";
import { $inject, z } from "alepha";
import { $repository } from "alepha/orm";
import { $action } from "alepha/server";

import { AgentHostService } from "../services/AgentHostService.ts";

/**
 * Agent hosts (#Q3985): the project's Agent hosts with what each has
 * (#Q4225), and the capability check on demand. Making a host an Agent host
 * is a switch of `updateHost`, under `host:update` in its home project.
 */
export class AgentHostController {
  protected readonly agents = $inject(AgentHostService);
  protected readonly projects = $repository(projects);
  protected readonly hostJobs = $inject(HostJobs);

  /**
   * The project's Agent hosts (#Q4225): its own and those lent to it, each
   * with its last check and what its jobs user has, the agent CLIs first.
   * What `lore agent hosts` and `agent_hosts` print.
   */
  listProjectAgentHosts = $action({
    use: [
      $ownsProject({
        param: "projectId",
        capability: "prompts",
        requires: "host:read",
      }),
    ],
    method: "GET",
    path: "/projects/:projectId/agent-hosts",
    schema: {
      params: z.object({ projectId: z.integer() }),
      response: z.object({
        items: z.array(
          z.object({
            id: z.uuid(),
            slug: z.string(),
            status: z.string().optional(),
            error: z.string().optional(),
            /** The project's default Agent host (#Q4636). */
            default: z.boolean(),
            agents: z.array(z.string()),
            tools: z.array(hostJobToolSchema),
          }),
        ),
      }),
    },
    handler: async ({ params }) => {
      const hosts = await this.agents.list(params.projectId);
      const project = await this.projects.findOne({
        where: { id: { eq: params.projectId } },
      });
      const fallback = await this.hostJobs.defaultAgentHost(
        params.projectId,
        project?.defaultHostId,
      );
      return {
        items: hosts.map((host) => ({
          id: host.id,
          slug: host.slug,
          ...agentHostStatusOf(host),
          default: fallback?.id === host.id,
          agents: AgentHostService.agentsOf(host.jobsTools),
          tools: host.jobsTools ?? [],
        })),
      };
    },
  });
}
