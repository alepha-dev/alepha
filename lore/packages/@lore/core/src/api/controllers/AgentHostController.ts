import { $inject, z } from "alepha";
import { $repository } from "alepha/orm";
import { $action } from "alepha/server";

import { projects } from "../entities/projects.ts";
import { agentAccountResourceSchema } from "../schemas/agentAccountResourceSchema.ts";
import { agentHostPlacementSchema } from "../schemas/agentHostPlacementSchema.ts";
import { agentHostSlotsSchema } from "../schemas/agentHostSlotsSchema.ts";
import { agentHostStatusOf } from "../schemas/agentHostStatus.ts";
import {
  agentHostToolSignIn,
  agentHostToolSignInSchema,
} from "../schemas/agentHostToolSignIn.ts";
import { hostJobToolSchema } from "../schemas/hostInventoryJobsSchema.ts";
import { machineNewRunsSchema } from "../schemas/machineNewRunsSchema.ts";
import { $ownsProject } from "../security/$ownsProject.ts";
import { AgentAccountService } from "../services/AgentAccountService.ts";
import { AgentHostPlacementPreview } from "../services/AgentHostPlacementPreview.ts";
import { AgentHostService } from "../services/AgentHostService.ts";
import { HostJobs } from "../services/HostJobs.ts";

/**
 * Agent hosts (#Q3985, core since #Q4891): the project's machines that run
 * jobs (#Q4968), with what each has (#Q4225). A machine runs jobs once its
 * operator runs `bay set runners:enabled true` on it. Decoupled from the
 * `prompts` capability so chat works even when Prompts is off.
 */
export class AgentHostController {
  protected readonly agents = $inject(AgentHostService);
  protected readonly projects = $repository(projects);
  protected readonly hostJobs = $inject(HostJobs);
  protected readonly accounts = $inject(AgentAccountService);
  protected readonly placement = $inject(AgentHostPlacementPreview);

  /**
   * The project's machines that run jobs (#Q4225): its own and those lent
   * to it, each with what its jobs user has, the agent CLIs first.
   * What `lore agent hosts`, `agent_hosts` and the bot dialog read.
   *
   * For a run of `agent` (or `agentAccount`, else the project's default) in
   * `lane` (`read` by default), each machine also says its New runs value,
   * its free slots in that lane and why it does not fit, and `auto` says
   * which machine a run that names none would take now, or why it would
   * wait (#E274).
   */
  listProjectAgentHosts = $action({
    use: [
      $ownsProject({
        param: "projectId",
        requires: "machine:read",
      }),
    ],
    method: "GET",
    path: "/projects/:projectId/agent-hosts",
    schema: {
      params: z.object({ projectId: z.integer() }),
      query: z.object({
        lane: z.enum(["read", "write", "chat"]).optional(),
        agent: z.string().max(32).optional(),
        agentAccount: z.string().max(200).optional(),
      }),
      response: z.object({
        items: z.array(
          z.object({
            id: z.uuid(),
            slug: z.string(),
            status: z.string().optional(),
            error: z.string().optional(),
            /**
             * The project's default Agent host (#Q4636), read by the pages
             * that still show it: New runs replaces it.
             */
            default: z.boolean(),
            /** Whether a run that names no machine may go there. */
            newRuns: machineNewRunsSchema,
            slots: agentHostSlotsSchema.optional(),
            /** Why it cannot run the run asked about. */
            refusal: z.string().optional(),
            /** Why it can, and not now. */
            waits: z.string().optional(),
            agents: z.array(z.string()),
            tools: z.array(
              hostJobToolSchema.extend({
                /**
                 * Where a job gets the tool's sign-in (#Q5267): only
                 * `needed` asks for one on the host.
                 */
                signIn: agentHostToolSignInSchema.optional(),
                /** The project's agent account a job signs in with. */
                projectAccount: z.string().optional(),
              }),
            ),
            /** Chat lane width when Bay supports chat sessions (#Q4892). */
            maxChatJobs: z.integer().optional(),
          }),
        ),
        auto: agentHostPlacementSchema,
      }),
    },
    handler: async ({ params, query }) => {
      const machines = await this.agents.listWithLoans(params.projectId);
      const project = await this.projects.findOne({
        where: { id: { eq: params.projectId } },
      });
      const fallback = await this.hostJobs.defaultAgentHost(
        params.projectId,
        project?.defaultMachineId,
      );
      const accounts = await this.accounts.list(params.projectId);
      const hostDefault = await this.accounts.defaultAgentOf(params.projectId);
      const preview = await this.placement.preview(params.projectId, query);
      return {
        items: machines.map(({ machine, runners, newRuns }) => ({
          id: machine.id,
          slug: machine.slug,
          ...agentHostStatusOf({ agentHost: true, jobsTools: runners.tools }),
          default: fallback?.id === machine.id,
          newRuns,
          ...AgentHostPlacementPreview.fitOf(preview, machine.id),
          agents: AgentHostService.agentsOf(runners.tools),
          tools: (runners.tools ?? []).map((tool) => ({
            ...tool,
            ...agentHostToolSignIn(tool, accounts, hostDefault),
          })),
          maxChatJobs: Math.max(1, runners.lanes?.chat ?? 1),
        })),
        auto: AgentHostPlacementPreview.autoOf(preview),
      };
    },
  });

  /**
   * The agent accounts a run may sign in with (#Q4637): the project's
   * `accounts` serving `agent`, its own and those lent to it, with which one
   * is the default. What the run dialog and Settings > Accounts read; the
   * writes are `AccountController`'s.
   */
  listAgentAccounts = $action({
    use: [$ownsProject({ requires: "account:read", param: "projectId" })],
    method: "GET",
    path: "/projects/:projectId/agent-accounts",
    schema: {
      params: z.object({ projectId: z.integer() }),
      response: z.object({
        items: z.array(agentAccountResourceSchema),
        /**
         * The host-signed-in agent the project defaults to (#Q4914),
         * `<Agent> (host)`; absent when an account is its default.
         */
        defaultAgent: z.string().optional(),
      }),
    },
    handler: async ({ params }) => {
      // Not through the cache: the page re-reads this right after it moved
      // the default, maybe from another replica (#Q5932).
      const defaultAgent = await this.accounts.defaultAgentOf(
        params.projectId,
        { fresh: true },
      );
      return {
        items: await this.accounts.list(params.projectId, {
          hostDefault: { agent: defaultAgent },
        }),
        ...(defaultAgent ? { defaultAgent } : {}),
      };
    },
  });

  /**
   * Makes an agent signed in on the machine the project's default (#Q4914),
   * in place of a default account.
   */
  setDefaultHostAgent = $action({
    use: [$ownsProject({ requires: "account:manage", param: "projectId" })],
    method: "POST",
    path: "/projects/:projectId/agent-default",
    schema: {
      params: z.object({ projectId: z.integer() }),
      body: z.object({ agent: z.string().min(1).max(32) }),
      response: z.object({ defaultAgent: z.string() }),
    },
    handler: async ({ params, body }) => ({
      defaultAgent: await this.accounts.setDefaultAgent(
        params.projectId,
        body.agent,
      ),
    }),
  });
}
