import {
  AgentAccountService,
  type AgentHostRef,
  HostJobs,
  ProjectRoster,
} from "@lore/core/api";
import {
  type AgentAccount,
  agentSpecOf,
  agentSupportsChat,
  ChatToolPolicy,
  DEFAULT_AGENT,
  jobRepositoryOf,
  modelBelongsTo,
  projects,
} from "@lore/core/schemas";
import { $inject, Alepha } from "alepha";
import { FileService } from "alepha/api/files";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { McpServerProvider } from "alepha/mcp";
import { $repository } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { NotFoundError, ValidationError } from "alepha/server";

import { type ChatAgent, chatAgents } from "../entities/chatAgents.ts";
import type {
  ChatAgentBody,
  ChatAgentResource,
  ChatAgentSource,
} from "../schemas/chatAgentResourceSchema.ts";
import { ChatAgentEngine } from "./ChatAgentEngine.ts";
import { ChatAgentMemory } from "./ChatAgentMemory.ts";
import { ChatBuckets } from "./ChatBuckets.ts";

/**
 * A project's chat agents (#E170, #Q4196): create, read, edit and delete,
 * and the handle and engine rules (#Q4891).
 *
 * A handle is what a message mentions: lowercase letters, digits and `-`, 2
 * to 32 characters, unique among the project's live agents, never a
 * built-in's (`lore`), never a member's mention handle. A member who takes
 * an agent's handle later loses to the agent, as with `@lore`.
 *
 * An agent may declare the tools it uses (#Q4430), each a name the
 * project's MCP tool surface has (`ChatAgentService.toolNames`): a typo is
 * refused when the agent is saved, not found out when a run offers nothing.
 *
 * Who may call what is the controller's (`chat:agent` for writes); this
 * checks what a row may hold.
 */
export class ChatAgentService {
  public static readonly HANDLE = /^[a-z0-9-]{2,32}$/;

  /**
   * Handles no project agent takes, whether or not AI is on: `lore` and `job`
   * are the built-in bots' handles even while they are not registered, so
   * switching AI or Prompts on never finds a project agent in their place
   * (#E236, #Q5597).
   */
  public static readonly RESERVED = ["lore", "job"];

  protected readonly alepha = $inject(Alepha);
  protected readonly agents = $repository(chatAgents);
  protected readonly projects = $repository(projects);
  protected readonly hostJobs = $inject(HostJobs);
  protected readonly agentAccounts = $inject(AgentAccountService);
  protected readonly roster = $inject(ProjectRoster);
  protected readonly files = $inject(FileService);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly memory = $inject(ChatAgentMemory);
  protected readonly engine = $inject(ChatAgentEngine);
  protected readonly log = $logger();

  /**
   * Whether any agent answers in this project: a host engine resolves (#Q4893,
   * #Q4899).
   */
  public async enabled(projectId: number): Promise<boolean> {
    return (await this.engine.of(projectId)).ok;
  }

  /**
   * Whether the project can run bots at all (#Q5262, #Q5697): an Agent host,
   * its own or lent (a machine whose `runners` module runs agent jobs, not a
   * deploy-only or monitor-only one), and either a usable account with the
   * `agent` capability (revoked ones do not count) or an agent signed in on
   * that host (#E201, #Q5418). What lists Settings > Bots; offline or busy
   * changes nothing here. It never reads the `chat` capability: bots work
   * with Chat off.
   */
  public async available(projectId: number): Promise<boolean> {
    const hosts = await this.hostJobs.agentHosts(projectId);
    if (!hosts.length) return false;
    if ((await this.agentAccounts.usable(projectId)).length > 0) return true;
    const defaultAgent = await this.agentAccounts.defaultAgentOf(projectId);
    if (defaultAgent && agentSupportsChat(defaultAgent)) return true;
    return hosts.some((host) =>
      (host.hostAgents ?? []).some(
        (cli) =>
          agentSupportsChat(cli) &&
          (!host.messageAgents || host.messageAgents.includes(cli)) &&
          !host.signedOutAgents?.includes(cli),
      ),
    );
  }

  /**
   * `lore` (when a host engine resolves) then the project's live agents: the
   * one list, read by the composer and the settings page alike.
   */
  public async list(projectId: number): Promise<ChatAgentResource[]> {
    const [project, own, hosts, accounts, hostEngine] = await Promise.all([
      this.projects.findOne({ where: { id: { eq: projectId } } }),
      this.agents.findMany({
        where: { projectId: { eq: projectId } },
        orderBy: [{ column: "createdAt", direction: "asc" }],
      }),
      this.hostJobs.agentHosts(projectId),
      this.agentAccounts.list(projectId),
      this.engine.of(projectId),
    ]);
    const defaultSource = ChatAgentEngine.defaultSource(project?.repositoryUrl);
    const hostSlugs = new Map(hosts.map((host) => [host.id, host.slug]));
    const accountNames = new Map(accounts.map((acc) => [acc.id, acc.name]));
    const builtins: ChatAgentResource[] = hostEngine.ok
      ? [
          {
            id: "lore",
            handle: "lore",
            name: "Lore",
            builtin: true,
            source: defaultSource,
          },
        ]
      : [];
    const shortIds = await this.memoryShortIds(projectId, own);
    return [
      ...builtins,
      ...own.map((agent) =>
        this.toResource(agent, false, shortIds, {
          hostSlugs,
          accountNames,
          defaultSource,
        }),
      ),
    ];
  }

  /**
   * One live agent, its pre-prompt included: a playbook is no secret to the
   * members who read chat.
   */
  public async get(
    projectId: number,
    agentId: string,
  ): Promise<ChatAgentResource> {
    const [agent, project, hosts, accounts] = await Promise.all([
      this.live(projectId, agentId),
      this.projects.findOne({ where: { id: { eq: projectId } } }),
      this.hostJobs.agentHosts(projectId),
      this.agentAccounts.list(projectId),
    ]);
    const shortIds = await this.memoryShortIds(projectId, [agent]);
    return this.toResource(agent, true, shortIds, {
      hostSlugs: new Map(hosts.map((host) => [host.id, host.slug])),
      accountNames: new Map(accounts.map((acc) => [acc.id, acc.name])),
      defaultSource: ChatAgentEngine.defaultSource(project?.repositoryUrl),
    });
  }

  /**
   * The short ids of the agents' memory folios, for their links: none when
   * the app gives no lookup or it fails.
   */
  protected async memoryShortIds(
    projectId: number,
    agents: ChatAgent[],
  ): Promise<Record<string, number>> {
    const ids = agents.flatMap((agent) =>
      agent.memoryFolioId ? [agent.memoryFolioId] : [],
    );
    if (!ids.length || !this.memory.shortIds) return {};
    try {
      return await this.memory.shortIds(projectId, ids);
    } catch (error) {
      this.log.warn("Chat agents: memory folios could not be read", error);
      return {};
    }
  }

  /**
   * Every tool name an agent may declare (#Q4895): derived directly from the
   * MCP registry minus `ChatToolPolicy.EXCLUDED` (and `memory_update`, which
   * is attached automatically to project agents).
   */
  public toolNames(): string[] {
    if (!this.alepha.has(McpServerProvider)) {
      return [];
    }
    return this.alepha
      .inject(McpServerProvider)
      .getTools()
      .map((tool) => tool.name)
      .filter(
        (name) =>
          !ChatToolPolicy.isExcluded(name) &&
          name !== ChatToolPolicy.MEMORY_TOOL,
      );
  }

  public async create(
    projectId: number,
    user: UserAccountToken,
    body: ChatAgentBody,
  ): Promise<ChatAgentResource> {
    const handle = await this.assertHandle(projectId, body.handle);
    const tools = this.assertTools(body.tools ?? []);
    if (body.avatar) await this.assertAvatar(body.avatar, user);
    const project = await this.projects.findOne({
      where: { id: { eq: projectId } },
    });
    const host = body.host?.trim()
      ? await this.assertHost(projectId, body.host.trim())
      : undefined;
    const effectiveHost =
      host ??
      (await this.hostJobs.defaultAgentHost(
        projectId,
        project?.defaultMachineId,
      ));
    const rawAccount = body.agentAccount?.trim() || undefined;
    const hostFromAccount = rawAccount?.startsWith("host:")
      ? rawAccount.slice("host:".length).trim()
      : undefined;
    const hostAgentRaw = body.agent?.trim() || hostFromAccount || undefined;
    const accountRaw = hostFromAccount ? undefined : rawAccount;
    if (hostAgentRaw && accountRaw) {
      const message =
        "Pick either an agent account or a host-signed-in agent, not both";
      throw new ValidationError(
        { part: "body", issues: [{ path: "/agent", message }] },
        { message },
      );
    }
    const hostAgent = hostAgentRaw
      ? this.assertHostAgent(hostAgentRaw, effectiveHost)
      : undefined;
    const account = accountRaw
      ? await this.assertAccount(projectId, accountRaw, effectiveHost)
      : undefined;
    const model = body.model?.trim() || undefined;
    if (model) {
      await this.assertModel(
        projectId,
        model,
        account,
        effectiveHost,
        hostAgent,
      );
    }
    const source = this.assertSource(
      body.source ?? undefined,
      project?.repositoryUrl,
      true,
      project?.repositoryProvider,
    );
    const agent = await this.agents.create({
      projectId,
      handle,
      name: body.name.trim(),
      prePrompt: body.prePrompt ?? "",
      ...(body.avatar ? { avatar: body.avatar } : {}),
      ...(host ? { hostId: host.id } : {}),
      ...(account ? { agentAccountId: account.id } : {}),
      ...(hostAgent ? { agent: hostAgent } : {}),
      ...(model ? { model } : {}),
      ...(source ? { source } : {}),
      ...(tools.length ? { tools } : {}),
      createdBy: user.id,
    });
    // Its memory (#Q4612), created with it, as its creator: best effort,
    // since the agent's first run creates one that is missing.
    const memoryFolioId = await this.memory
      .create?.({ projectId, agentId: agent.id, name: agent.name, user })
      .catch((error: unknown) => {
        this.log.warn("Chat agent: its memory folio was not created", error);
        return undefined;
      });
    if (!memoryFolioId) return this.get(projectId, agent.id);
    const saved = await this.agents.updateById(agent.id, { memoryFolioId });
    return this.get(projectId, saved.id);
  }

  /**
   * Only the fields given change; `avatar`, `host`, `agentAccount` and
   * `model` set to `null` are cleared back to defaults, and an empty `tools`
   * goes back to every tool.
   */
  public async update(
    projectId: number,
    agentId: string,
    user: UserAccountToken,
    body: Partial<ChatAgentBody>,
  ): Promise<ChatAgentResource> {
    const agent = await this.live(projectId, agentId);
    const project = await this.projects.findOne({
      where: { id: { eq: projectId } },
    });
    const patch: Record<string, unknown> = {};
    if (body.handle !== undefined && body.handle !== agent.handle) {
      patch.handle = await this.assertHandle(projectId, body.handle, agent.id);
    }
    if (body.name !== undefined) patch.name = body.name.trim();
    if (body.prePrompt !== undefined) patch.prePrompt = body.prePrompt;

    let nextHost: AgentHostRef | undefined;
    if (body.host !== undefined) {
      if (body.host?.trim()) {
        nextHost = await this.assertHost(projectId, body.host.trim());
        patch.hostId = nextHost.id;
      } else {
        patch.hostId = null;
      }
    } else if (agent.hostId) {
      const hosts = await this.hostJobs.agentHosts(projectId);
      nextHost = hosts.find((it) => it.id === agent.hostId);
    }
    const effectiveHost =
      nextHost ??
      (await this.hostJobs.defaultAgentHost(
        projectId,
        project?.defaultMachineId,
      ));

    const rawAccountPatch =
      body.agentAccount !== undefined
        ? body.agentAccount?.trim() || ""
        : undefined;
    const hostFromAccountPatch = rawAccountPatch?.startsWith("host:")
      ? rawAccountPatch.slice("host:".length).trim()
      : undefined;
    const effectiveBodyAgent =
      body.agent !== undefined
        ? body.agent
        : hostFromAccountPatch !== undefined
          ? hostFromAccountPatch
          : rawAccountPatch !== undefined
            ? null
            : undefined;
    const effectiveBodyAccount =
      hostFromAccountPatch !== undefined ? null : body.agentAccount;

    if (effectiveBodyAgent?.trim() && effectiveBodyAccount?.trim()) {
      const message =
        "Pick either an agent account or a host-signed-in agent, not both";
      throw new ValidationError(
        { part: "body", issues: [{ path: "/agent", message }] },
        { message },
      );
    }

    let nextAccount: AgentAccount | undefined;
    let nextHostAgent: string | undefined;

    if (effectiveBodyAgent !== undefined) {
      if (effectiveBodyAgent?.trim()) {
        nextHostAgent = this.assertHostAgent(
          effectiveBodyAgent.trim(),
          effectiveHost,
        );
        patch.agent = nextHostAgent;
        patch.agentAccountId = null;
      } else {
        patch.agent = null;
      }
    } else if (agent.agent && !effectiveBodyAccount?.trim()) {
      nextHostAgent =
        body.host !== undefined
          ? this.assertHostAgent(agent.agent, effectiveHost)
          : agent.agent;
    }

    if (effectiveBodyAccount !== undefined) {
      if (effectiveBodyAccount?.trim()) {
        nextAccount = await this.assertAccount(
          projectId,
          effectiveBodyAccount.trim(),
          effectiveHost,
        );
        patch.agentAccountId = nextAccount.id;
        patch.agent = null;
      } else {
        patch.agentAccountId = null;
      }
    } else if (agent.agentAccountId && !nextHostAgent) {
      nextAccount =
        body.host !== undefined
          ? await this.assertAccount(
              projectId,
              agent.agentAccountId,
              effectiveHost,
            )
          : await this.agentAccounts
              .find(projectId, agent.agentAccountId)
              .catch(() => undefined);
    }

    if (body.model !== undefined) {
      const model = body.model?.trim() || null;
      if (model) {
        await this.assertModel(
          projectId,
          model,
          nextAccount,
          effectiveHost,
          nextHostAgent,
        );
      }
      patch.model = model;
    } else if (
      (body.agentAccount !== undefined ||
        body.agent !== undefined ||
        body.host !== undefined) &&
      agent.model?.trim()
    ) {
      // Switching hosts, accounts or host agents must not leave an incompatible model behind.
      await this.assertModel(
        projectId,
        agent.model.trim(),
        nextAccount,
        effectiveHost,
        nextHostAgent,
      );
    }

    if (body.source !== undefined) {
      patch.source =
        body.source === null
          ? null
          : this.assertSource(
              body.source,
              project?.repositoryUrl,
              false,
              project?.repositoryProvider,
            );
    }

    if (body.tools !== undefined) {
      const tools = this.assertTools(body.tools);
      patch.tools = tools.length ? tools : null;
    }
    let replaced: string | undefined;
    if (body.avatar !== undefined && body.avatar !== (agent.avatar ?? null)) {
      if (body.avatar) await this.assertAvatar(body.avatar, user);
      patch.avatar = body.avatar ?? null;
      replaced = agent.avatar;
    }
    const updated = Object.keys(patch).length
      ? await this.agents.updateById(agent.id, patch as never)
      : agent;
    // The old picture is nobody's any more: no answer points at a file,
    // they read the agent's current one.
    if (replaced) {
      await this.files.deleteFiles([replaced], {
        bucket: ChatBuckets.AGENT_AVATAR_BUCKET,
      });
    }
    return this.get(projectId, updated.id);
  }

  /**
   * A soft delete: the handle is freed and the row and its avatar kept, so
   * past answers still show the agent's name and picture.
   */
  public async remove(projectId: number, agentId: string): Promise<void> {
    const agent = await this.live(projectId, agentId);
    await this.agents.updateById(agent.id, {
      handle: null,
      deletedAt: this.dateTime.nowISOString(),
    } as never);
  }

  public toResource(
    agent: ChatAgent,
    full = false,
    memoryShortIds: Record<string, number> = {},
    resolved?: {
      hostSlugs?: Map<string, string>;
      accountNames?: Map<string, string>;
      defaultSource?: ChatAgentSource;
    },
  ): ChatAgentResource {
    const memoryShortId = agent.memoryFolioId
      ? memoryShortIds[agent.memoryFolioId]
      : undefined;
    const hostSlug = agent.hostId
      ? resolved?.hostSlugs?.get(agent.hostId)
      : undefined;
    const accountName = agent.agentAccountId
      ? resolved?.accountNames?.get(agent.agentAccountId)
      : undefined;
    const source = agent.source ?? resolved?.defaultSource;
    return {
      id: agent.id,
      handle: agent.handle ?? "",
      name: agent.name,
      builtin: false,
      ...(agent.avatar
        ? { avatarId: agent.avatar, avatarUrl: `/api/files/${agent.avatar}` }
        : {}),
      ...(agent.hostId ? { hostId: agent.hostId } : {}),
      ...(hostSlug ? { hostSlug } : {}),
      ...(agent.agentAccountId ? { agentAccountId: agent.agentAccountId } : {}),
      ...(accountName ? { agentAccountName: accountName } : {}),
      ...(agent.agent ? { agent: agent.agent } : {}),
      ...(agent.model ? { model: agent.model } : {}),
      ...(source ? { source } : {}),
      ...(agent.tools?.length ? { tools: agent.tools } : {}),
      ...(agent.memoryFolioId ? { memoryFolioId: agent.memoryFolioId } : {}),
      ...(memoryShortId !== undefined
        ? { memoryFolioShortId: memoryShortId }
        : {}),
      ...(agent.createdBy ? { createdBy: agent.createdBy } : {}),
      createdAt: agent.createdAt,
      ...(agent.deletedAt ? { deletedAt: agent.deletedAt } : {}),
      ...(full ? { prePrompt: agent.prePrompt } : {}),
    };
  }

  protected async live(projectId: number, agentId: string): Promise<ChatAgent> {
    const agent = await this.agents.findOne({
      where: {
        id: { eq: agentId },
        projectId: { eq: projectId },
      },
    });
    if (!agent) throw new NotFoundError("Agent not found");
    return agent;
  }

  /**
   * Validates an explicit Agent host reference (slug or uuid) for chat (#Q4891).
   */
  protected async assertHost(
    projectId: number,
    ref: string,
  ): Promise<AgentHostRef> {
    const refuse = (message: string) =>
      new ValidationError(
        { part: "body", issues: [{ path: "/host", message }] },
        { message },
      );
    const hosts = await this.hostJobs.agentHosts(projectId);
    const host = hosts.find((it) => it.id === ref || it.slug === ref);
    if (!host) {
      throw refuse(
        hosts.length
          ? `No Agent host "${ref}" in this project: it has ${hosts.map((it) => it.slug).join(", ")}`
          : `No Agent host "${ref}" in this project: configure an Agent host first`,
      );
    }
    if (host.maxChatJobs == null) {
      throw refuse(
        `Agent host "${host.slug}" does not support chat sessions yet: upgrade Bay on ${host.slug}`,
      );
    }
    return host;
  }

  /**
   * Validates an explicit agent account reference (name or uuid) for chat (#Q4891).
   */
  protected async assertAccount(
    projectId: number,
    ref: string,
    host?: AgentHostRef,
  ): Promise<AgentAccount> {
    const refuse = (message: string) =>
      new ValidationError(
        { part: "body", issues: [{ path: "/agentAccount", message }] },
        { message },
      );
    let account: AgentAccount;
    try {
      account = await this.agentAccounts.find(projectId, ref);
    } catch (error) {
      if (error instanceof NotFoundError) {
        throw refuse(`No agent account "${ref}" in this project`);
      }
      throw error;
    }
    if (account.revokedAt) {
      throw refuse(
        `The agent account "${account.name}" is revoked: pick another one`,
      );
    }
    if (!agentSupportsChat(account.agent)) {
      const name = agentSpecOf(account.agent)?.name ?? account.agent;
      throw refuse(
        `Agent account "${account.name}" runs ${name}, which cannot hold a chat session: chat requires ${ChatAgentEngine.supportedAgentNames()}`,
      );
    }
    if (host?.agents && !host.agents.includes(account.agent)) {
      throw refuse(
        `Agent host "${host.slug}" does not have ${account.agent} installed`,
      );
    }
    if (host?.messageAgents && !host.messageAgents.includes(account.agent)) {
      throw refuse(
        `${account.agent} on host "${host.slug}" does not support chat messages`,
      );
    }
    return account;
  }

  /**
   * Validates an explicit host-signed-in agent CLI (`antigravity`, etc.) for
   * chat (#Q5418).
   */
  protected assertHostAgent(cli: string, host?: AgentHostRef): string {
    const refuse = (message: string) =>
      new ValidationError(
        { part: "body", issues: [{ path: "/agent", message }] },
        { message },
      );
    const spec = agentSpecOf(cli);
    if (!spec || !agentSupportsChat(cli)) {
      throw refuse(
        `${spec?.name ?? cli} cannot hold a chat session: chat requires ${ChatAgentEngine.supportedAgentNames()}`,
      );
    }
    if (host?.agents && !host.agents.includes(cli)) {
      throw refuse(`Agent host "${host.slug}" does not have ${cli} installed`);
    }
    if (host?.messageAgents && !host.messageAgents.includes(cli)) {
      throw refuse(
        `${cli} on host "${host.slug}" does not support chat messages`,
      );
    }
    if (host?.signedOutAgents?.includes(cli)) {
      throw refuse(
        `${spec.name} is signed out on "${host.slug}"${spec.signInCommand ? `: run ${spec.signInCommand}` : ""}`,
      );
    }
    return cli;
  }

  /**
   * Validates a model id against the agent CLI the chat agent will run (#Q4891, #Q5418).
   */
  protected async assertModel(
    projectId: number,
    model: string,
    explicitAccount?: AgentAccount,
    host?: AgentHostRef,
    explicitHostAgent?: string,
  ): Promise<void> {
    let agent = explicitHostAgent ?? explicitAccount?.agent;
    if (!agent) {
      const defaultAgent = await this.agentAccounts.defaultAgentOf(projectId);
      if (defaultAgent && agentSupportsChat(defaultAgent)) {
        agent = defaultAgent;
      } else {
        const account = await this.agentAccounts.defaultFor(projectId);
        agent = account?.agent ?? DEFAULT_AGENT;
      }
    }
    const hostModels = host?.hostAgentModels?.[agent];
    if (!modelBelongsTo(agent, model, hostModels)) {
      const message = `The model "${model}" is not a ${agent} model: pick one of its models, or clear it for the default`;
      throw new ValidationError(
        { part: "body", issues: [{ path: "/model", message }] },
        { message },
      );
    }
  }

  /**
   * Validates the agent's source mode (`read` or `none`, never `write`) and
   * resolves the default on create (#Q4891).
   */
  protected assertSource(
    raw: ChatAgentSource | undefined,
    repositoryUrl: string | undefined | null,
    applyDefault: boolean,
    repositoryProvider?: string | null,
  ): ChatAgentSource | undefined {
    const hasRepo =
      jobRepositoryOf(repositoryUrl, { provider: repositoryProvider }) !==
      undefined;
    if (raw === undefined) {
      return applyDefault ? (hasRepo ? "read" : "none") : undefined;
    }
    if ((raw as string) !== "read" && (raw as string) !== "none") {
      const message =
        'Chat agents only support source "read" or "none", never "write"';
      throw new ValidationError(
        { part: "body", issues: [{ path: "/source", message }] },
        { message },
      );
    }
    if (raw === "read" && !hasRepo) {
      const message =
        'Cannot set source to "read": this project has no configured git repository';
      throw new ValidationError(
        { part: "body", issues: [{ path: "/source", message }] },
        { message },
      );
    }
    return raw;
  }

  /**
   * The handle, normalised, or a refusal on the `handle` field saying why.
   */
  protected async assertHandle(
    projectId: number,
    raw: string,
    selfId?: string,
  ): Promise<string> {
    const handle = raw.trim().toLowerCase();
    const refuse = (message: string) =>
      new ValidationError(
        { part: "body", issues: [{ path: "/handle", message }] },
        { message },
      );
    if (!ChatAgentService.HANDLE.test(handle)) {
      throw refuse(
        "A handle is 2 to 32 lowercase letters, digits or dashes, like jarvis",
      );
    }
    if (ChatAgentService.RESERVED.includes(handle)) {
      throw refuse(`@${handle} is the built-in agent`);
    }
    const taken = await this.agents.findOne({
      where: {
        projectId: { eq: projectId },
        handle: { eq: handle },
      },
    });
    if (taken && taken.id !== selfId) {
      throw refuse(`Another agent here is already @${handle}`);
    }
    const members = await this.roster.of(projectId);
    if (members.some((it) => it.name.toLowerCase() === handle)) {
      throw refuse(`A member of the project is already @${handle}`);
    }
    return handle;
  }

  /**
   * The declared tools, trimmed and without repeats, in the order given, or
   * a refusal on the `tools` field naming the first one the assistant does
   * not have, with the names it does.
   */
  protected assertTools(raw: string[]): string[] {
    const tools = [...new Set(raw.map((name) => name.trim()).filter(Boolean))];
    if (!tools.length) return tools;
    const known = this.toolNames();
    const unknown = tools.find((name) => !known.includes(name));
    if (unknown) {
      const message = known.length
        ? `No tool is named '${unknown}'. An agent may declare: ${known.join(", ")}`
        : `No tool is named '${unknown}': this Lore's assistant has no tools`;
      throw new ValidationError(
        { part: "body", issues: [{ path: "/tools", message }] },
        { message },
      );
    }
    return tools;
  }

  /**
   * An avatar is an image its setter uploaded to the agent avatar bucket.
   */
  protected async assertAvatar(
    fileId: string,
    user: UserAccountToken,
  ): Promise<void> {
    const found = await this.files.fileRepository.findOne({
      where: {
        id: { eq: fileId },
        creator: { eq: user.id },
        bucket: { eq: ChatBuckets.AGENT_AVATAR_BUCKET },
      },
    });
    if (!found) {
      const message = "Upload the avatar to chat-agent-avatars first";
      throw new ValidationError(
        { part: "body", issues: [{ path: "/avatar", message }] },
        { message },
      );
    }
  }
}
