import { $inject } from "alepha";
import { $repository } from "alepha/orm";
import { BadRequestError } from "alepha/server";

import { hostProjects } from "../entities/hostProjects.ts";
import { type Host, hosts } from "../entities/hosts.ts";
import { agentHostStatusOf } from "../schemas/agentHostStatus.ts";
import { agentSpecOf } from "../schemas/agentRegistry.ts";
import type {
  HostJobTool,
  HostJobToolModel,
  HostJobToolQuota,
} from "../schemas/hostInventoryJobsSchema.ts";
import { HostJobs } from "./HostJobs.ts";

/**
 * Agent hosts (#Q3985): hosts that run agent CLI jobs.
 *
 * Hosts stay what they are (review answer 1): one boolean, `agentHost`, on
 * a host that already runs jobs (`jobsAllowed`). Its operator installs an
 * agent CLI by hand; since #E187 a job signs it in with the project's agent
 * account, sent in its spec. There is no check job any more (#Q4636): the
 * host's status is derived from the agent CLIs its inventory reports
 * (`agentHostStatusOf`).
 *
 * A project runs its agent jobs on any of its Agent hosts, its own or lent
 * ones (#Q4223), its default one when a run names none (#Q4636).
 */
export class AgentHostService {
  /**
   * The agent CLIs a host reports as answering (#Q4220): found, and its
   * version command did not fail.
   */
  public static agentsOf(tools: HostJobTool[] | undefined | null): string[] {
    return (tools ?? [])
      .filter((tool) => tool.kind === "agent" && tool.found && !tool.error)
      .map((tool) => tool.name);
  }

  protected readonly hosts = $repository(hosts);
  protected readonly loans = $repository(hostProjects);
  protected readonly port = $inject(HostJobs);

  constructor() {
    // `HostController` sets the role through the port (#E175).
    this.port.registerAgentHostRole({
      set: (host, on) => this.setAgentHost(host, on),
    });
    // The agent kind finds its host through the port.
    this.port.registerAgentHosts({
      list: async (projectId) =>
        (await this.listWithLoans(projectId)).map(({ host, addedAt }) => {
          const { status } = agentHostStatusOf(host);
          const tools = host.jobsTools;
          const hostAgents = tools
            ? tools
                .filter(
                  (tool) =>
                    tool.kind === "agent" &&
                    tool.found &&
                    !tool.error &&
                    tool.signedIn === true &&
                    agentSpecOf(tool.name) !== undefined,
                )
                .map((tool) => tool.name)
            : undefined;
          const signedOutAgents = tools
            ? tools
                .filter(
                  (tool) =>
                    tool.kind === "agent" &&
                    tool.found &&
                    !tool.error &&
                    tool.signedIn === false &&
                    agentSpecOf(tool.name) !== undefined,
                )
                .map((tool) => tool.name)
            : undefined;
          const hostAgentQuotas: Record<string, HostJobToolQuota[]> = {};
          const hostAgentModels: Record<string, HostJobToolModel[]> = {};
          for (const tool of tools ?? []) {
            if (tool.kind !== "agent" || !tool.found || tool.error) continue;
            if (tool.quota?.length) hostAgentQuotas[tool.name] = tool.quota;
            if (tool.models?.length) hostAgentModels[tool.name] = tool.models;
          }
          const messageAgents = tools
            ? tools
                .filter(
                  (tool) =>
                    tool.kind === "agent" &&
                    tool.found &&
                    !tool.error &&
                    tool.messages === true,
                )
                .map((tool) => tool.name)
            : undefined;
          return {
            id: host.id,
            slug: host.slug,
            addedAt,
            ...(status ? { status } : {}),
            ...(host.offlineSince ? { offline: true } : {}),
            ...(tools ? { agents: AgentHostService.agentsOf(tools) } : {}),
            ...(messageAgents ? { messageAgents } : {}),
            ...(hostAgents ? { hostAgents } : {}),
            ...(signedOutAgents ? { signedOutAgents } : {}),
            ...(Object.keys(hostAgentQuotas).length ? { hostAgentQuotas } : {}),
            ...(Object.keys(hostAgentModels).length ? { hostAgentModels } : {}),
            ...(host.jobsSources ? { sources: true } : {}),
            ...(host.jobsUser ? { jobsUser: host.jobsUser } : {}),
            ...(host.jobsGitHubTokens ? { githubTokens: true } : {}),
            ...(host.jobsAgentAccounts ? { agentAccounts: true } : {}),
            ...(host.jobsGitRemotes ? { gitRemotes: true } : {}),
            ...(host.jobsMaxChatJobs != null
              ? { maxChatJobs: host.jobsMaxChatJobs }
              : {}),
            ...(tools?.some(
              (tool) => tool.name === "gh" && tool.signedIn === false,
            )
              ? { ghSignedOut: true }
              : {}),
          };
        }),
    });
  }

  /**
   * Makes a host an Agent host or not. On, it needs `jobsAllowed`.
   */
  public async setAgentHost(host: Host, on: boolean): Promise<void> {
    if (on && !host.jobsAllowed) {
      throw new BadRequestError(
        `Host "${host.slug}" does not run jobs: allow jobs on it first`,
      );
    }
    await this.hosts.updateById(host.id, { agentHost: on });
  }

  /**
   * The Agent hosts a project may use: its own and those lent to it, with
   * jobs allowed (#Q4223), by slug.
   */
  public async list(projectId: number): Promise<Host[]> {
    return (await this.listWithLoans(projectId)).map(({ host }) => host);
  }

  /**
   * The same, each with when it came to the project: created there, or lent.
   */
  public async listWithLoans(
    projectId: number,
  ): Promise<Array<{ host: Host; addedAt: string }>> {
    const loans = await this.loans.findMany({
      where: { projectId: { eq: projectId } },
    });
    const candidates = await this.hosts.findMany({
      where: { agentHost: { eq: true }, jobsAllowed: { eq: true } },
    });
    return candidates
      .filter(
        (host) =>
          host.projectId === projectId ||
          loans.some((loan) => loan.hostId === host.id),
      )
      .map((host) => ({
        host,
        addedAt:
          host.projectId === projectId
            ? String(host.createdAt)
            : String(loans.find((loan) => loan.hostId === host.id)!.createdAt),
      }))
      .sort((a, b) => a.host.slug.localeCompare(b.host.slug));
  }
}
