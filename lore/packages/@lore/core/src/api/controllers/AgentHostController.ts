import { $inject, z } from "alepha";
import { $repository } from "alepha/orm";
import { $action } from "alepha/server";

import { projects } from "../entities/projects.ts";
import { agentHostStatusOf } from "../schemas/agentHostStatus.ts";
import { hostJobToolSchema } from "../schemas/hostInventoryJobsSchema.ts";
import { $ownsProject } from "../security/$ownsProject.ts";
import { AgentHostService } from "../services/AgentHostService.ts";
import { HostJobs } from "../services/HostJobs.ts";

/**
 * Agent hosts (#Q3985, core since #Q4891): the project's Agent hosts with
 * what each has (#Q4225). Making a host an Agent host is a switch of
 * `updateHost`, under `host:update` in its home project. Decoupled from the
 * `prompts` capability so host-backed chat works even when Prompts is off.
 */
export class AgentHostController {
  protected readonly agents = $inject(AgentHostService);
  protected readonly projects = $repository(projects);
  protected readonly hostJobs = $inject(HostJobs);

  /**
   * The project's Agent hosts (#Q4225): its own and those lent to it, each
   * with its last check and what its jobs user has, the agent CLIs first.
   * What `lore agent hosts`, `agent_hosts` and the chat agent dialog read.
   */
  listProjectAgentHosts = $action({
    use: [
      $ownsProject({
        param: "projectId",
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
            /** Chat lane width when Bay supports chat sessions (#Q4892). */
            maxChatJobs: z.integer().optional(),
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
          ...(host.jobsMaxChatJobs != null
            ? { maxChatJobs: host.jobsMaxChatJobs }
            : {}),
        })),
      };
    },
  });
}
