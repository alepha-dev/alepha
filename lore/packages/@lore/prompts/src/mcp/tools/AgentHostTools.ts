import { ProjectTools } from "@lore/core/mcp";
import { $inject } from "alepha";
import { $tool } from "alepha/mcp";

import { AgentHostController } from "../../api/controllers/AgentHostController.ts";
import {
  agentHostsParamsSchema,
  agentHostsResultSchema,
} from "../schemas/agentHostSchemas.ts";

/**
 * `agent_hosts` (#Q4225), split out of core's `JobTools` with the Agent
 * host controller (#E175). The `job_*` tools stay core's: a job is a host
 * job, and its history outlives the capability.
 */
export class AgentHostTools {
  protected readonly projects = $inject(ProjectTools);
  protected readonly agentHosts = $inject(AgentHostController);

  agent_hosts = $tool({
    title: "List Agent hosts",
    description:
      "The project's Agent hosts, its own and those lent to it: each one's status (available when an agent CLI answers, and why not otherwise), whether it is the project's default, the agent CLIs it reports, and every tool its jobs user has (agent CLIs, docker, node, bun, git, gh, playwright-cli, cf, lore) with a version or the error of its version command. A job signs its agent in with the project's agent account (agent_account_list), never the host's. Readable by members whose rank grants host:read.",
    annotations: { readOnlyHint: true },
    schema: { params: agentHostsParamsSchema, result: agentHostsResultSchema },
    handler: async ({ params }) => {
      const projectId = await this.projects.resolveProjectId(
        params.project,
        params.project_name,
      );
      const { items } = await this.agentHosts.listProjectAgentHosts({
        params: { projectId },
      });
      return { hosts: items };
    },
  });
}
