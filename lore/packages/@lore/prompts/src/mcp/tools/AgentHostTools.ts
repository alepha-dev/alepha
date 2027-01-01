import { AgentHostController } from "@lore/core/api";
import { ProjectTools } from "@lore/core/mcp";
import { $inject } from "alepha";
import { $tool } from "alepha/mcp";

import { AgentRunController } from "../../api/controllers/AgentRunController.ts";
import {
  agentHostsParamsSchema,
  agentHostsResultSchema,
  agentRunParamsSchema,
  agentRunResultSchema,
} from "../schemas/agentHostSchemas.ts";

/**
 * `agent_hosts` (#Q4225), split out of core's `JobTools` with the Agent
 * host controller (#E175). The `job_*` tools stay core's: a job is a host
 * job, and its history outlives the capability.
 */
export class AgentHostTools {
  protected readonly projects = $inject(ProjectTools);
  protected readonly agentHosts = $inject(AgentHostController);
  protected readonly agentRuns = $inject(AgentRunController);

  agent_hosts = $tool({
    title: "List Agent hosts",
    description:
      "The project's Agent hosts, its own and those lent to it: each one's status (available when an agent CLI answers, and why not otherwise), its New runs value (newRuns), its free slots in the lane asked about and why it does not fit, the agent CLIs it reports, and every tool its jobs user has (agent CLIs, docker, node, bun, git, gh, playwright-cli, cf, lore) with version, host sign-in state, where a job gets its sign-in (signIn), optional quota and live model list. Claude and Copilot jobs sign in with a project agent account (account_list) and gh with a token of their own, so a host signed out of them needs nothing; only signIn needed asks for a sign-in on the host (Antigravity and Codex always). auto says which machine a run that names none would take now, or why it would wait, for the lane and the agent (or account) given, else a read run of the project's default. Readable by members whose rank grants host:read.",
    annotations: { readOnlyHint: true },
    schema: { params: agentHostsParamsSchema, result: agentHostsResultSchema },
    handler: async ({ params }) => {
      const projectId = await this.projects.resolveProjectId(
        params.project,
        params.project_name,
      );
      const { items, auto } = await this.agentHosts.listProjectAgentHosts({
        params: { projectId },
        query: {
          ...(params.lane ? { lane: params.lane } : {}),
          ...(params.agent ? { agent: params.agent } : {}),
          ...(params.agentAccount ? { agentAccount: params.agentAccount } : {}),
        },
      });
      return { hosts: items, auto };
    },
  });

  agent_run = $tool({
    title: "Run an agent on the Agent host",
    description:
      "Hand free text to an agent CLI (Claude Code, Copilot CLI, Antigravity, Codex) on the project's Agent host, with no saved prompt: answers the job's id and page, and the machine that has it, or why it waits for one when it names none. The job is an agent job like prompt_run's: follow it with job_get (and log), job_poke, job_cancel, and continue one that failed, timed out or was cancelled with continue. The agent reads the project's repository at ref (the default branch when absent) and never writes to it. Needs prompt:manage, host:update and host:read, since free text skips the review a saved prompt gets. An agent job cannot run one.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: { params: agentRunParamsSchema, result: agentRunResultSchema },
    // The job's card in the conversation (#Q6825, #E275).
    ui: { view: () => import("../../view/JobCard.tsx") },
    handler: async ({ params }) => {
      const projectId = await this.projects.resolveProjectId(
        params.project,
        params.project_name,
      );
      return this.agentRuns.runAgent({
        params: { projectId },
        body: {
          text: params.text,
          ...(params.host ? { host: params.host } : {}),
          ...(params.agentAccount ? { agentAccount: params.agentAccount } : {}),
          ...(params.agent ? { agent: params.agent } : {}),
          ...(params.model ? { model: params.model } : {}),
          ...(params.ref ? { ref: params.ref } : {}),
          ...(params.timeout ? { timeout: params.timeout } : {}),
          ...(params.idle ? { idle: params.idle } : {}),
          ...(params.continue ? { continue: params.continue } : {}),
        },
      });
    },
  });
}
