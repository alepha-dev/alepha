import {
  AgentAccountService,
  type AgentHostRef,
  HostJobs,
  ProjectSecurityService,
} from "@lore/core/api";
import {
  AGENT_IDS,
  AGENT_SPECS,
  type AgentAccount,
  agentSpecOf,
  agentSupportsChat,
  jobRepositoryOf,
  modelBelongsTo,
  type Project,
  projects,
} from "@lore/core/schemas";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";
import { NotFoundError } from "alepha/server";

import type { ChatAgent } from "../entities/chatAgents.ts";
import type { ChatAgentSource } from "../schemas/chatAgentResourceSchema.ts";

/**
 * Why a project or chat agent cannot run a host-backed chat session (#Q4891).
 */
export type ChatAgentEngineRefusalCode =
  | "no_host"
  | "host_not_found"
  | "host_offline"
  | "bay_needs_upgrade"
  | "no_account"
  | "account_not_found"
  | "account_revoked"
  | "unsupported_agent"
  | "agent_missing_on_host"
  | "agent_signed_out"
  | "invalid_model"
  | "source_needs_repository";

/**
 * Resolved execution engine for `@lore` or a project chat agent (#Q4891, #Q5418).
 */
export interface ChatAgentEngineResolved {
  ok: true;
  host: AgentHostRef;
  account?: { id: string; name: string; agent: string };
  hostLogin?: boolean;
  agent: string;
  model?: string;
  source: ChatAgentSource;
  /**
   * The project row loaded while resolving the engine, reused by downstream
   * preamble and job launch paths so they do not re-query `projects` (#Q5607).
   */
  project?: Project;
  /**
   * Resolved git repository URL (`null` when none), forwarded to
   * `AgentJobs.start` so it skips a duplicate repository lookup (#Q5607).
   */
  repository: string | null;
}

/**
 * Structured refusal when a project or chat agent has no usable host engine.
 */
export interface ChatAgentEngineRefusal {
  ok: false;
  code: ChatAgentEngineRefusalCode;
  reason: string;
}

export type ChatAgentEngineResult =
  | ChatAgentEngineResolved
  | ChatAgentEngineRefusal;

/**
 * Resolves the host, agent account, CLI, model and source a chat session runs
 * with (#E202, #Q4891). Every later quest (`#Q4893` sessions, `#Q4898` float)
 * reads only this resolver so there is one source of truth for engine gating
 * and structured refusal reasons.
 */
export class ChatAgentEngine {
  protected readonly projects = $repository(projects);
  protected readonly hostJobs = $inject(HostJobs);
  protected readonly agentAccounts = $inject(AgentAccountService);

  /**
   * Default source mode for a chat agent or `@lore`: `read` when the project
   * has a configured git remote (`jobRepositoryOf`), else `none`.
   */
  public static defaultSource(
    repositoryUrl?: string | null,
    repositoryProvider?: string | null,
  ): ChatAgentSource {
    return jobRepositoryOf(repositoryUrl, { provider: repositoryProvider })
      ? "read"
      : "none";
  }

  /**
   * Human-readable list of agents supported for host-backed chat sessions.
   */
  public static supportedAgentNames(): string {
    return AGENT_IDS.filter((id) => agentSupportsChat(id))
      .map((id) => AGENT_SPECS[id].name)
      .join(" or ");
  }

  /**
   * Resolves the host engine for a project's `@lore` (`agent` omitted) or for
   * a specific `chat_agents` row.
   */
  public async of(
    projectId: number,
    agent?: Pick<
      ChatAgent,
      "hostId" | "agentAccountId" | "agent" | "model" | "source"
    > | null,
  ): Promise<ChatAgentEngineResult> {
    const project = await this.projects.findOne(
      { where: { id: { eq: projectId } } },
      { cache: { ttl: ProjectSecurityService.PROJECT_CACHE_TTL_MS } },
    );
    const hosts = await this.hostJobs.agentHosts(projectId);

    // 1. Resolve Agent host.
    let host: AgentHostRef | undefined;
    if (agent?.hostId) {
      host = hosts.find((it) => it.id === agent.hostId);
      if (!host) {
        return {
          ok: false,
          code: "host_not_found",
          reason:
            "This agent's configured Agent host is no longer available to the project.",
        };
      }
    } else {
      host = await this.hostJobs.defaultAgentHost(
        projectId,
        project?.defaultMachineId,
        hosts,
      );
      if (!host) {
        return {
          ok: false,
          code: "no_host",
          reason:
            "This project has no default Agent host: configure an Agent host in Settings > Hosts.",
        };
      }
    }
    if (host.offline) {
      return {
        ok: false,
        code: "host_offline",
        reason: `Agent host "${host.slug}" is offline right now.`,
      };
    }
    if (host.maxChatJobs == null) {
      return {
        ok: false,
        code: "bay_needs_upgrade",
        reason: `Agent host "${host.slug}" does not support chat sessions yet: upgrade Bay on ${host.slug}.`,
      };
    }

    // 2. Resolve host-login CLI or agent account (#Q4891, #Q5418).
    let account: AgentAccount | undefined;
    let hostLoginCli: string | undefined;

    if (agent?.agent?.trim()) {
      hostLoginCli = agent.agent.trim();
    } else if (agent?.agentAccountId) {
      try {
        account = await this.agentAccounts.find(
          projectId,
          agent.agentAccountId,
        );
      } catch (error) {
        if (error instanceof NotFoundError) {
          return {
            ok: false,
            code: "account_not_found",
            reason:
              "This agent's configured agent account is no longer available to the project.",
          };
        }
        throw error;
      }
      if (account.revokedAt) {
        return {
          ok: false,
          code: "account_revoked",
          reason: `The agent account "${account.name}" is revoked: pick another one.`,
        };
      }
    } else {
      // @lore or project agent with neither explicit account nor explicit host CLI:
      // 1) project's default host agent (#Q4914) if chat-capable,
      // 2) project's default agent account,
      // 3) zero-account fallback to first signed-in chat-capable host agent.
      const defaultAgent = project?.defaultAgent ?? undefined;
      if (defaultAgent && agentSupportsChat(defaultAgent)) {
        hostLoginCli = defaultAgent;
      } else {
        account = await this.agentAccounts.defaultFor(projectId);
        if (!account) {
          const fallbackCli = (await this.hasZeroAccounts(projectId, project))
            ? (host.hostAgents ?? []).find(
                (cli) =>
                  agentSupportsChat(cli) &&
                  (!host.messageAgents || host.messageAgents.includes(cli)) &&
                  !host.signedOutAgents?.includes(cli),
              )
            : undefined;
          if (fallbackCli) {
            hostLoginCli = fallbackCli;
          } else {
            return {
              ok: false,
              code: "no_account",
              reason: `This project has no default agent account for chat: add a ${ChatAgentEngine.supportedAgentNames()} account in Settings > Accounts or sign in a host agent.`,
            };
          }
        }
      }
    }

    const cli = hostLoginCli ?? account!.agent;
    const isHostLogin = Boolean(hostLoginCli);

    if (!agentSupportsChat(cli)) {
      const name = agentSpecOf(cli)?.name ?? cli;
      return {
        ok: false,
        code: "unsupported_agent",
        reason: isHostLogin
          ? `${name} cannot hold a chat session: chat requires ${ChatAgentEngine.supportedAgentNames()}.`
          : `Agent account "${account!.name}" runs ${name}, which cannot hold a chat session: chat requires ${ChatAgentEngine.supportedAgentNames()}.`,
      };
    }

    if (host.agents && !host.agents.includes(cli)) {
      return {
        ok: false,
        code: "agent_missing_on_host",
        reason: `Agent host "${host.slug}" does not have ${cli} installed.`,
      };
    }
    if (host.messageAgents && !host.messageAgents.includes(cli)) {
      return {
        ok: false,
        code: "unsupported_agent",
        reason: `${cli} on host "${host.slug}" does not support chat messages.`,
      };
    }
    if (isHostLogin && host.signedOutAgents?.includes(cli)) {
      const spec = agentSpecOf(cli);
      return {
        ok: false,
        code: "agent_signed_out",
        reason: `${spec?.name ?? cli} is signed out on "${host.slug}"${spec?.signInCommand ? `: run ${spec.signInCommand}` : ""}.`,
      };
    }

    // 3. Validate model (guards legacy rows with invalid or mismatched models).
    const model = agent?.model?.trim() || undefined;
    if (model) {
      const hostModels = host.hostAgentModels?.[cli];
      if (!modelBelongsTo(cli, model, hostModels)) {
        return {
          ok: false,
          code: "invalid_model",
          reason: `The model "${model}" does not belong to ${cli}: pick one of its models or clear it to use the default.`,
        };
      }
    }

    // 4. Resolve source (`read` when project has a git remote, else `none`).
    const repository =
      jobRepositoryOf(project?.repositoryUrl, {
        provider: project?.repositoryProvider,
      }) ?? null;
    const hasRepo = repository !== null;
    const source: ChatAgentSource =
      agent?.source ??
      ChatAgentEngine.defaultSource(
        project?.repositoryUrl,
        project?.repositoryProvider,
      );
    if (source === "read" && !hasRepo) {
      return {
        ok: false,
        code: "source_needs_repository",
        reason:
          'This agent is configured with source "read", but the project has no configured git repository.',
      };
    }
    return {
      ok: true,
      host,
      ...(account
        ? {
            account: {
              id: account.id,
              name: account.name,
              agent: account.agent,
            },
          }
        : { hostLogin: true }),
      agent: cli,
      ...(model ? { model } : {}),
      source,
      ...(project ? { project } : {}),
      repository,
    };
  }

  /**
   * True only when the project has no agent accounts at all and no saved
   * default account id (mirroring `AgentJobService.hasZeroAccounts`, #Q5418).
   */
  protected async hasZeroAccounts(
    projectId: number,
    project?: { defaultAgentAccountId?: string } | null,
  ): Promise<boolean> {
    const existing = await this.agentAccounts.list(projectId);
    if (existing.length > 0) return false;
    return !project?.defaultAgentAccountId;
  }
}
