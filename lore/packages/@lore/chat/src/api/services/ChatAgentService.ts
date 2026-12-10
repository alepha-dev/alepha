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
import {
  type ChatAgentPersona,
  ChatResponderRegistry,
} from "./ChatResponderRegistry.ts";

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
 * assistant has (`ChatResponderRegistry.toolNames`): a typo is refused when
 * the agent is saved, not found out when a run offers nothing.
 *
 * Who may call what is the controller's (`chat:agent` for writes); this
 * checks what a row may hold.
 */
export class ChatAgentService {
  public static readonly HANDLE = /^[a-z0-9-]{2,32}$/;

  /**
   * Handles no project agent takes, whether or not AI is on: `lore` is the
   * built-in's even while it is not registered, so switching AI on never
   * finds a project agent in its place.
   */
  public static readonly RESERVED = ["lore"];

  protected readonly alepha = $inject(Alepha);
  protected readonly agents = $repository(chatAgents);
  protected readonly projects = $repository(projects);
  protected readonly hostJobs = $inject(HostJobs);
  protected readonly agentAccounts = $inject(AgentAccountService);
  protected readonly registry = $inject(ChatResponderRegistry);
  protected readonly roster = $inject(ProjectRoster);
  protected readonly files = $inject(FileService);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly memory = $inject(ChatAgentMemory);
  protected readonly engine = $inject(ChatAgentEngine);
  protected readonly log = $logger();

  /**
   * Whether any agent answers in this project: either a host engine resolves
   * (#Q4893) or a legacy responder engine is registered.
   */
  public async enabled(projectId: number): Promise<boolean> {
    if (this.registry.engine()) return true;
    return (await this.engine.of(projectId)).ok;
  }

  /**
   * `lore` (when enabled) then the project's live agents: the one list,
   * read by the composer and the settings page alike.
   */
  public async list(projectId: number): Promise<ChatAgentResource[]> {
    const [project, own, hosts, accounts, hostEngine] = await Promise.all([
      this.projects.findOne({ where: { id: { eq: projectId } } }),
      this.agents.findMany({
        where: { projectId: { eq: projectId }, deletedAt: { isNull: true } },
        orderBy: [{ column: "createdAt", direction: "asc" }],
      }),
      this.hostJobs.agentHosts(projectId),
      this.agentAccounts.list(projectId),
      this.engine.of(projectId),
    ]);
    const defaultSource = ChatAgentEngine.defaultSource(project?.repositoryUrl);
    const hostSlugs = new Map(hosts.map((host) => [host.id, host.slug]));
    const accountNames = new Map(accounts.map((acc) => [acc.id, acc.name]));
    const builtins = this.registry
      .builtins()
      .map((responder): ChatAgentResource => ({
        id: responder.name,
        handle: responder.name,
        name: responder.label,
        builtin: true,
        source: defaultSource,
      }));
    if (hostEngine.ok && !builtins.some((it) => it.handle === "lore")) {
      builtins.unshift({
        id: "lore",
        handle: "lore",
        name: "Lore",
        builtin: true,
        source: defaultSource,
      });
    }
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
   * is attached automatically to project agents), falling back to the legacy
   * responder registry when MCP tools are not loaded in an isolated test.
   */
  public toolNames(): string[] {
    if (this.alepha.has(McpServerProvider)) {
      const mcp = this.alepha
        .inject(McpServerProvider)
        .getTools()
        .map((tool) => tool.name)
        .filter(
          (name) =>
            !ChatToolPolicy.isExcluded(name) &&
            name !== ChatToolPolicy.MEMORY_TOOL,
        );
      if (mcp.length > 0) return mcp;
    }
    return this.registry.toolNames();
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
      (await this.hostJobs.defaultAgentHost(projectId, project?.defaultHostId));
    const account = body.agentAccount?.trim()
      ? await this.assertAccount(
          projectId,
          body.agentAccount.trim(),
          effectiveHost,
        )
      : undefined;
    const model = body.model?.trim() || undefined;
    if (model) {
      await this.assertModel(projectId, model, account, effectiveHost);
    }
    const source = this.assertSource(
      body.source ?? undefined,
      project?.repositoryUrl,
      true,
    );
    const agent = await this.agents.create({
      projectId,
      handle,
      name: body.name.trim(),
      prePrompt: body.prePrompt ?? "",
      ...(body.avatar ? { avatar: body.avatar } : {}),
      ...(host ? { hostId: host.id } : {}),
      ...(account ? { agentAccountId: account.id } : {}),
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
      (await this.hostJobs.defaultAgentHost(projectId, project?.defaultHostId));

    let nextAccount: AgentAccount | undefined;
    if (body.agentAccount !== undefined) {
      if (body.agentAccount?.trim()) {
        nextAccount = await this.assertAccount(
          projectId,
          body.agentAccount.trim(),
          effectiveHost,
        );
        patch.agentAccountId = nextAccount.id;
      } else {
        patch.agentAccountId = null;
      }
    } else if (agent.agentAccountId) {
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
        await this.assertModel(projectId, model, nextAccount, effectiveHost);
      }
      patch.model = model;
    } else if (
      (body.agentAccount !== undefined || body.host !== undefined) &&
      agent.model?.trim()
    ) {
      // Switching hosts or accounts must not leave an incompatible model behind.
      await this.assertModel(
        projectId,
        agent.model.trim(),
        nextAccount,
        effectiveHost,
      );
    }

    if (body.source !== undefined) {
      patch.source =
        body.source === null
          ? null
          : this.assertSource(body.source, project?.repositoryUrl, false);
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

  /**
   * What a run of one live agent is (#Q4827): its name, playbook, model,
   * tools and memory, for a turn started outside a room, the assistant's
   * panel. A 404 for an agent deleted or of another project.
   */
  public async persona(
    projectId: number,
    agentId: string,
  ): Promise<ChatAgentPersona> {
    return ChatAgentService.personaOf(await this.live(projectId, agentId));
  }

  /**
   * An agent's row as a run reads it.
   */
  public static personaOf(agent: ChatAgent): ChatAgentPersona {
    return {
      id: agent.id,
      name: agent.name,
      instructions: agent.prePrompt,
      ...(agent.model ? { model: agent.model } : {}),
      ...(agent.tools?.length ? { tools: agent.tools } : {}),
      ...(agent.memoryFolioId ? { memoryFolioId: agent.memoryFolioId } : {}),
    };
  }

  protected async live(projectId: number, agentId: string): Promise<ChatAgent> {
    const agent = await this.agents.findOne({
      where: {
        id: { eq: agentId },
        projectId: { eq: projectId },
        deletedAt: { isNull: true },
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
   * Validates a model id against the agent CLI the chat agent will run (#Q4891).
   */
  protected async assertModel(
    projectId: number,
    model: string,
    explicitAccount?: AgentAccount,
    host?: AgentHostRef,
  ): Promise<void> {
    const account =
      explicitAccount ?? (await this.agentAccounts.defaultFor(projectId));
    const agent = account?.agent ?? DEFAULT_AGENT;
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
  ): ChatAgentSource | undefined {
    const hasRepo = jobRepositoryOf(repositoryUrl) !== undefined;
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
    if (
      ChatAgentService.RESERVED.includes(handle) ||
      this.registry.builtins().some((it) => it.name === handle)
    ) {
      throw refuse(`@${handle} is the built-in agent`);
    }
    const taken = await this.agents.findOne({
      where: {
        projectId: { eq: projectId },
        handle: { eq: handle },
        deletedAt: { isNull: true },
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
