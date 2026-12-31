import {
  AgentAccountService,
  type AgentHostRef,
  BuiltinBotRegistry,
  HostJobs,
  ProjectRoster,
} from "@lore/core/api";
import {
  type AgentAccount,
  agentSpecOf,
  agentSupportsChat,
  BotSprites,
  type BuiltinBot,
  ChatToolPolicy,
  DEFAULT_AGENT,
  jobRepositoryOf,
  modelBelongsTo,
  projects,
} from "@lore/core/schemas";
import { $inject, Alepha } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { McpServerProvider } from "alepha/mcp";
import { $repository, DbConflictError } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { NotFoundError, ValidationError } from "alepha/server";

import { type Bot, bots } from "../entities/bots.ts";
import type {
  BotBody,
  BotResource,
  BotSource,
} from "../schemas/botResourceSchema.ts";
import { BotEngine } from "./BotEngine.ts";
import { BotMemoryService } from "./BotMemoryService.ts";

/**
 * A project's bots (#E170, #Q4196): create, read, edit and delete,
 * and the handle and engine rules (#Q4891).
 *
 * A handle is what a message mentions: lowercase letters, digits and `-`, 2
 * to 32 characters, unique among the project's live agents, never a
 * built-in's (`lore`), never a member's mention handle. A member who takes
 * an agent's handle later loses to the agent, as with `@lore`.
 *
 * An agent may declare the tools it uses (#Q4430), each a name the
 * project's MCP tool surface has (`BotService.toolNames`): a typo is
 * refused when the agent is saved, not found out when a run offers nothing.
 *
 * Who may call what is the controller's (`bot:manage` for writes); this
 * checks what a row may hold.
 *
 * **Built-in bots** (#E240) are core's `BuiltinBotRegistry`'s: listed
 * first, gated by their `needs`, addressed by their handle. A project
 * customises one with a lazy override row (`bots.builtin`), created by its
 * first edit, as a built-in prompt's row is: its handle and name are the
 * registry's and never change, as its sprite does, it is never deleted, and
 * {@link reset} hard-deletes it, back to the defaults.
 */
export class BotService {
  /**
   * A bot's name (#Q5857): what a mention holds, in any case.
   */
  public static readonly NAME = /^[A-Za-z0-9-]{2,32}$/;

  /**
   * Handles no project agent takes, whether or not AI is on: `lore` and `runner`
   * are the built-in bots' handles even while they are not registered, so
   * switching AI or Prompts on never finds a project agent in their place
   * (#E236, #Q5597). Every handle on `BuiltinBotRegistry` is reserved too
   * ({@link reserved}, #E240).
   */
  public static readonly RESERVED = ["lore", "runner"];

  public static readonly UUID =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  protected readonly alepha = $inject(Alepha);
  protected readonly agents = $repository(bots);
  protected readonly projects = $repository(projects);
  protected readonly hostJobs = $inject(HostJobs);
  protected readonly agentAccounts = $inject(AgentAccountService);
  protected readonly roster = $inject(ProjectRoster);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly memory = $inject(BotMemoryService);
  protected readonly engine = $inject(BotEngine);
  protected readonly builtinBots = $inject(BuiltinBotRegistry);
  protected readonly log = $logger();

  /**
   * Every handle no project bot may take: `lore`, `runner` and every
   * registered built-in's (#E240).
   */
  public reserved(): string[] {
    return [
      ...new Set([...BotService.RESERVED, ...this.builtinBots.handles()]),
    ];
  }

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
   * The built-ins the project can use (#E240): interactive ones while a
   * host engine resolves, job-mode ones while their `needs` hold; then the
   * project's live agents: the one list, read by the composer, Agents mode
   * and the settings page alike.
   */
  public async list(projectId: number): Promise<BotResource[]> {
    const [project, rows, hosts, accounts, hostEngine, usable, memories] =
      await Promise.all([
        this.projects.findOne({ where: { id: { eq: projectId } } }),
        this.agents.findMany({
          where: { projectId: { eq: projectId } },
          orderBy: [{ column: "createdAt", direction: "asc" }],
        }),
        this.hostJobs.agentHosts(projectId),
        this.agentAccounts.list(projectId),
        this.engine.of(projectId),
        this.builtinBots.usable(projectId),
        this.memory.builtinFolios(projectId),
      ]);
    const own = rows.filter((row) => !row.builtin);
    const overrides = new Map(
      rows.flatMap((row) =>
        row.builtin && row.handle ? [[row.handle, row] as const] : [],
      ),
    );
    const defaultSource = BotEngine.defaultSource(project?.repositoryUrl);
    const hostSlugs = new Map(hosts.map((host) => [host.id, host.slug]));
    const accountNames = new Map(accounts.map((acc) => [acc.id, acc.name]));
    const resolved = { hostSlugs, accountNames, defaultSource };
    const shortIds = await this.memoryShortIds(projectId, [
      ...own.map((agent) => agent.memoryFolioId),
      ...memories.values(),
    ]);
    const builtins = usable
      .filter((bot) => bot.mode === "job" || hostEngine.ok)
      .map((bot) => ({
        ...this.builtinResource(
          bot,
          overrides.get(bot.handle),
          false,
          resolved,
        ),
        ...BotService.memoryLink(memories.get(bot.handle), shortIds),
      }));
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
  public async get(projectId: number, agentId: string): Promise<BotResource> {
    const builtin = await this.builtinOf(projectId, agentId);
    const [agent, project, hosts, accounts] = await Promise.all([
      builtin ? Promise.resolve(builtin.row) : this.live(projectId, agentId),
      this.projects.findOne({ where: { id: { eq: projectId } } }),
      this.hostJobs.agentHosts(projectId),
      this.agentAccounts.list(projectId),
    ]);
    const resolved = {
      hostSlugs: new Map(hosts.map((host) => [host.id, host.slug])),
      accountNames: new Map(accounts.map((acc) => [acc.id, acc.name])),
      defaultSource: BotEngine.defaultSource(project?.repositoryUrl),
    };
    if (builtin) {
      const folioId = (await this.memory.builtinFolios(projectId)).get(
        builtin.bot.handle,
      );
      return {
        ...this.builtinResource(builtin.bot, builtin.row, true, resolved),
        ...BotService.memoryLink(
          folioId,
          await this.memoryShortIds(projectId, [folioId]),
        ),
      };
    }
    const shortIds = await this.memoryShortIds(projectId, [
      agent!.memoryFolioId,
    ]);
    return this.toResource(agent!, true, shortIds, resolved);
  }

  /**
   * The built-in `idOrHandle` names, by its handle or its override row's
   * id, with that row when the project has one; undefined for a project
   * bot. A built-in the project cannot use (`needs`) is not found.
   */
  protected async builtinOf(
    projectId: number,
    idOrHandle: string,
  ): Promise<{ bot: BuiltinBot; row?: Bot } | undefined> {
    let handle: string | undefined;
    let row: Bot | undefined;
    // A handle in any case (#Q5857): `/bots/Lander` is `@lander`.
    if (this.builtinBots.has(idOrHandle.toLowerCase())) {
      handle = idOrHandle.toLowerCase();
      row = await this.engine.builtinOverride(projectId, handle);
    } else if (BotService.UUID.test(idOrHandle)) {
      const found = await this.agents.findOne({
        where: {
          id: { eq: idOrHandle },
          projectId: { eq: projectId },
          builtin: { eq: true },
        },
      });
      if (!found?.handle || !this.builtinBots.has(found.handle)) {
        return undefined;
      }
      handle = found.handle;
      row = found;
    } else {
      return undefined;
    }
    if (!(await this.builtinBots.usableIn(projectId, handle))) {
      throw new NotFoundError(`No bot @${handle} in this project`);
    }
    return { bot: this.builtinBots.get(handle)!, ...(row ? { row } : {}) };
  }

  /**
   * A built-in as the list and a read answer it (#E240): the registry's
   * identity, with what the project's override row changed.
   */
  protected builtinResource(
    bot: BuiltinBot,
    row: Bot | undefined,
    full: boolean,
    resolved: {
      hostSlugs?: Map<string, string>;
      accountNames?: Map<string, string>;
      defaultSource?: BotSource;
    },
  ): BotResource {
    const hostSlug = row?.hostId
      ? resolved.hostSlugs?.get(row.hostId)
      : undefined;
    const accountName = row?.agentAccountId
      ? resolved.accountNames?.get(row.agentAccountId)
      : undefined;
    const source =
      bot.mode === "interactive"
        ? (row?.source ?? resolved.defaultSource)
        : undefined;
    const tools = row?.tools?.length ? row.tools : bot.defaultTools;
    const playbook = row?.prePrompt?.trim()
      ? row.prePrompt
      : (bot.defaultPlaybook ?? "");
    return {
      id: bot.handle,
      handle: bot.handle,
      name: bot.name,
      builtin: true,
      mode: bot.mode,
      sprite: bot.sprite,
      ...(bot.needs ? { needs: bot.needs } : {}),
      overridden: !!row,
      ...(row?.hostId ? { hostId: row.hostId } : {}),
      ...(hostSlug ? { hostSlug } : {}),
      ...(row?.agentAccountId ? { agentAccountId: row.agentAccountId } : {}),
      ...(accountName ? { agentAccountName: accountName } : {}),
      ...(row?.agent ? { agent: row.agent } : {}),
      ...(row?.model ? { model: row.model } : {}),
      ...(source ? { source } : {}),
      ...(tools?.length ? { tools } : {}),
      ...(full ? { prePrompt: playbook } : {}),
    };
  }

  /**
   * The short ids of bots' memory folios, for their links: none when the
   * lookup fails.
   */
  protected async memoryShortIds(
    projectId: number,
    folioIds: (string | undefined)[],
  ): Promise<Record<string, number>> {
    const ids = folioIds.filter((it): it is string => !!it);
    if (!ids.length) return {};
    try {
      return await this.memory.shortIds(projectId, ids);
    } catch (error) {
      this.log.warn("Bots: memory folios could not be read", error);
      return {};
    }
  }

  /**
   * A bot's memory folio as its resource carries it: the short id only while
   * the folio is there to open.
   */
  protected static memoryLink(
    folioId: string | undefined,
    shortIds: Record<string, number>,
  ): Pick<BotResource, "memoryFolioId" | "memoryFolioShortId"> {
    if (!folioId) return {};
    const shortId = shortIds[folioId];
    return {
      memoryFolioId: folioId,
      ...(shortId !== undefined ? { memoryFolioShortId: shortId } : {}),
    };
  }

  /**
   * Every tool name an agent may declare (#Q4895): derived directly from the
   * MCP registry, every tool of it (#Q5896) but the two a chat holds whatever
   * is chosen: `memory_update`, every bot's, and
   * `card_show`.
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
          name !== ChatToolPolicy.MEMORY_TOOL &&
          // Every chat's, never chosen (#E249).
          name !== ChatToolPolicy.CARD_TOOL,
      );
  }

  public async create(
    projectId: number,
    user: UserAccountToken,
    body: BotBody,
  ): Promise<BotResource> {
    const { name, handle } = await this.assertName(projectId, body.name);
    const tools = this.assertTools(body.tools ?? []);
    const sprite =
      body.sprite === undefined
        ? BotSprites.fromSeed(handle)
        : this.assertSprite(body.sprite);
    const project = await this.projects.findOne({
      where: { id: { eq: projectId } },
    });
    const host = body.host?.trim()
      ? await this.assertHost(projectId, body.host.trim())
      : undefined;
    // With no machine of its own, a bot runs on any Auto or Spare one
    // (#E274): checked against what they have together.
    const effectiveHost =
      host ?? BotEngine.poolHost(await this.hostJobs.agentHosts(projectId));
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
      name,
      prePrompt: body.prePrompt ?? "",
      sprite,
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
      .create(projectId, agent.name, user)
      .catch((error: unknown) => {
        this.log.warn("Bot: its memory folio was not created", error);
        return undefined;
      });
    if (!memoryFolioId) return this.get(projectId, agent.id);
    const saved = await this.agents.updateById(agent.id, { memoryFolioId });
    return this.get(projectId, saved.id);
  }

  /**
   * Only the fields given change; `host`, `agentAccount` and
   * `model` set to `null` are cleared back to defaults, and an empty `tools`
   * goes back to every tool.
   */
  public async update(
    projectId: number,
    agentId: string,
    user: UserAccountToken,
    body: Partial<BotBody>,
  ): Promise<BotResource> {
    const builtin = await this.builtinOf(projectId, agentId);
    if (builtin) this.assertBuiltinPatch(builtin.bot, body);
    // A built-in's first edit creates its override row (#E240), removed
    // again when the edit is refused, so a failed first PATCH leaves the
    // built-in as it was rather than an empty override.
    if (builtin && !builtin.row) {
      const created = await this.createOverride(projectId, builtin.bot, user);
      try {
        return await this.applyUpdate(projectId, user, body, builtin, created);
      } catch (error) {
        await this.agents
          .deleteMany({ id: { eq: created.id } }, { force: true })
          .catch(() => undefined);
        throw error;
      }
    }
    const agent = builtin ? builtin.row! : await this.live(projectId, agentId);
    return this.applyUpdate(projectId, user, body, builtin, agent);
  }

  protected async applyUpdate(
    projectId: number,
    user: UserAccountToken,
    body: Partial<BotBody>,
    builtin: Awaited<ReturnType<BotService["builtinOf"]>>,
    agent: Bot,
  ): Promise<BotResource> {
    // A job-mode built-in runs agent jobs, not chat sessions: its host,
    // account and agent need not hold one.
    const chat = builtin?.bot.mode !== "job";
    const project = await this.projects.findOne({
      where: { id: { eq: projectId } },
    });
    const patch: Record<string, unknown> = {};
    if (
      !builtin &&
      body.name !== undefined &&
      body.name.trim() !== agent.name
    ) {
      const { name, handle } = await this.assertName(
        projectId,
        body.name,
        agent.id,
      );
      patch.name = name;
      if (handle !== agent.handle) patch.handle = handle;
    }
    if (body.prePrompt !== undefined) {
      // A built-in's playbook equal to the registry's keeps following it.
      patch.prePrompt =
        builtin &&
        body.prePrompt.trim() === (builtin.bot.defaultPlaybook ?? "").trim()
          ? ""
          : body.prePrompt;
    }

    let nextHost: AgentHostRef | undefined;
    if (body.host !== undefined) {
      if (body.host?.trim()) {
        nextHost = await this.assertHost(projectId, body.host.trim(), chat);
        patch.hostId = nextHost.id;
      } else {
        patch.hostId = null;
      }
    } else if (agent.hostId) {
      const hosts = await this.hostJobs.agentHosts(projectId);
      nextHost = hosts.find((it) => it.id === agent.hostId);
    }
    const effectiveHost =
      nextHost ?? BotEngine.poolHost(await this.hostJobs.agentHosts(projectId));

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
          chat,
        );
        patch.agent = nextHostAgent;
        patch.agentAccountId = null;
      } else {
        patch.agent = null;
      }
    } else if (agent.agent && !effectiveBodyAccount?.trim()) {
      nextHostAgent =
        body.host !== undefined
          ? this.assertHostAgent(agent.agent, effectiveHost, chat)
          : agent.agent;
    }

    if (effectiveBodyAccount !== undefined) {
      if (effectiveBodyAccount?.trim()) {
        nextAccount = await this.assertAccount(
          projectId,
          effectiveBodyAccount.trim(),
          effectiveHost,
          chat,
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
              chat,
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
          chat,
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
        chat,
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
    if (body.sprite !== undefined) {
      patch.sprite = this.assertSprite(body.sprite);
    }
    const updated = Object.keys(patch).length
      ? await this.agents.updateById(agent.id, patch as never)
      : agent;
    return this.get(projectId, updated.id);
  }

  /**
   * Back to a built-in's defaults (#E240): its override row is deleted,
   * and the next run reads the registry and the project defaults. A
   * built-in the project never changed is answered as it is.
   */
  public async reset(projectId: number, botId: string): Promise<BotResource> {
    const builtin = await this.builtinOf(projectId, botId);
    if (!builtin) {
      if (BotService.UUID.test(botId)) await this.live(projectId, botId);
      const message =
        "Only a built-in bot is reset: edit or delete a project bot instead";
      throw new ValidationError(
        { part: "params", issues: [{ path: "/botId", message }] },
        { message },
      );
    }
    await this.agents.deleteMany(
      {
        projectId: { eq: projectId },
        handle: { eq: builtin.bot.handle },
        builtin: { eq: true },
      },
      { force: true },
    );
    return this.get(projectId, builtin.bot.handle);
  }

  /**
   * A built-in's override row, created by its first edit (#E240): the
   * registry's handle and name, no playbook of its own yet. A project bot
   * holding the handle from before the built-in existed refuses it.
   */
  protected async createOverride(
    projectId: number,
    bot: BuiltinBot,
    user: UserAccountToken,
  ): Promise<Bot> {
    try {
      return await this.agents.create({
        projectId,
        handle: bot.handle,
        name: bot.name,
        prePrompt: "",
        builtin: true,
        createdBy: user.id,
      });
    } catch (error) {
      if (!(error instanceof DbConflictError)) throw error;
      // Two first edits at once: the other one created it.
      const row = await this.engine.builtinOverride(projectId, bot.handle);
      if (row) return row;
      const message = `A project bot is already @${bot.handle}: rename it before changing the built-in`;
      throw new ValidationError(
        { part: "body", issues: [{ path: "/handle", message }] },
        { message },
      );
    }
  }

  /**
   * What a built-in's edit may not change (#E240): its name (the
   * registry's, which its handle is) and its picture (it draws its icon).
   */
  protected assertBuiltinPatch(bot: BuiltinBot, body: Partial<BotBody>): void {
    const refuse = (path: string, message: string) =>
      new ValidationError(
        { part: "body", issues: [{ path, message }] },
        { message },
      );
    if (body.name !== undefined && body.name.trim() !== bot.name) {
      throw refuse("/name", `@${bot.handle} is built in: its name stays`);
    }
    if (body.sprite !== undefined) {
      throw refuse(
        "/sprite",
        `@${bot.handle} is built in: it is drawn with its own sprite`,
      );
    }
  }

  /**
   * A soft delete: the handle is freed and the row kept, so past answers
   * still show the agent's name and sprite. A built-in is
   * never deleted (#E240): reset it to its defaults instead.
   */
  public async remove(projectId: number, agentId: string): Promise<void> {
    if (await this.builtinOf(projectId, agentId)) {
      const message =
        "A built-in bot cannot be deleted: reset it to its defaults instead";
      throw new ValidationError(
        { part: "params", issues: [{ path: "/botId", message }] },
        { message },
      );
    }
    const agent = await this.live(projectId, agentId);
    await this.agents.updateById(agent.id, {
      handle: null,
      deletedAt: this.dateTime.nowISOString(),
    } as never);
  }

  public toResource(
    agent: Bot,
    full = false,
    memoryShortIds: Record<string, number> = {},
    resolved?: {
      hostSlugs?: Map<string, string>;
      accountNames?: Map<string, string>;
      defaultSource?: BotSource;
    },
  ): BotResource {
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
      sprite: BotSprites.ofRow(agent),
      ...(agent.hostId ? { hostId: agent.hostId } : {}),
      ...(hostSlug ? { hostSlug } : {}),
      ...(agent.agentAccountId ? { agentAccountId: agent.agentAccountId } : {}),
      ...(accountName ? { agentAccountName: accountName } : {}),
      ...(agent.agent ? { agent: agent.agent } : {}),
      ...(agent.model ? { model: agent.model } : {}),
      ...(source ? { source } : {}),
      ...(agent.tools?.length ? { tools: agent.tools } : {}),
      ...BotService.memoryLink(agent.memoryFolioId, memoryShortIds),
      ...(agent.createdBy ? { createdBy: agent.createdBy } : {}),
      createdAt: agent.createdAt,
      ...(agent.deletedAt ? { deletedAt: agent.deletedAt } : {}),
      ...(full ? { prePrompt: agent.prePrompt } : {}),
    };
  }

  protected async live(projectId: number, agentId: string): Promise<Bot> {
    // A handle no built-in has is no row id: Postgres refuses to compare
    // one with a uuid column.
    if (!BotService.UUID.test(agentId)) {
      throw new NotFoundError("Agent not found");
    }
    const agent = await this.agents.findOne({
      where: {
        id: { eq: agentId },
        projectId: { eq: projectId },
        builtin: { eq: false },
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
    chat = true,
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
    if (chat && host.maxChatJobs == null) {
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
    chat = true,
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
    if (chat && !agentSupportsChat(account.agent)) {
      const name = agentSpecOf(account.agent)?.name ?? account.agent;
      throw refuse(
        `Agent account "${account.name}" runs ${name}, which cannot hold a chat session: chat requires ${BotEngine.supportedAgentNames()}`,
      );
    }
    if (host?.agents && !host.agents.includes(account.agent)) {
      throw refuse(
        `Agent host "${host.slug}" does not have ${account.agent} installed`,
      );
    }
    if (
      chat &&
      host?.messageAgents &&
      !host.messageAgents.includes(account.agent)
    ) {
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
  protected assertHostAgent(
    cli: string,
    host?: AgentHostRef,
    chat = true,
  ): string {
    const refuse = (message: string) =>
      new ValidationError(
        { part: "body", issues: [{ path: "/agent", message }] },
        { message },
      );
    const spec = agentSpecOf(cli);
    if (!spec || (chat && !agentSupportsChat(cli))) {
      throw refuse(
        `${spec?.name ?? cli} cannot hold a chat session: chat requires ${BotEngine.supportedAgentNames()}`,
      );
    }
    if (host?.agents && !host.agents.includes(cli)) {
      throw refuse(`Agent host "${host.slug}" does not have ${cli} installed`);
    }
    if (chat && host?.messageAgents && !host.messageAgents.includes(cli)) {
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
   * Validates a model id against the agent CLI the bot will run (#Q4891, #Q5418).
   */
  protected async assertModel(
    projectId: number,
    model: string,
    explicitAccount?: AgentAccount,
    host?: AgentHostRef,
    explicitHostAgent?: string,
    chat = true,
  ): Promise<void> {
    let agent = explicitHostAgent ?? explicitAccount?.agent;
    if (!agent) {
      const defaultAgent = await this.agentAccounts.defaultAgentOf(projectId);
      if (defaultAgent && (!chat || agentSupportsChat(defaultAgent))) {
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
    raw: BotSource | undefined,
    repositoryUrl: string | undefined | null,
    applyDefault: boolean,
    repositoryProvider?: string | null,
  ): BotSource | undefined {
    const hasRepo =
      jobRepositoryOf(repositoryUrl, { provider: repositoryProvider }) !==
      undefined;
    if (raw === undefined) {
      return applyDefault ? (hasRepo ? "read" : "none") : undefined;
    }
    if ((raw as string) !== "read" && (raw as string) !== "none") {
      const message =
        'Bots only support source "read" or "none", never "write"';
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
   * The name, trimmed, and the handle it gives (#Q5857): a bot is mentioned
   * by its name in any case, `@Jarvis` or `@jarvis`, so the name is what a
   * mention can hold and its lowercase is the handle stored and matched.
   * A refusal on the `name` field says why.
   */
  protected async assertName(
    projectId: number,
    raw: string,
    selfId?: string,
  ): Promise<{ name: string; handle: string }> {
    const name = raw.trim();
    const handle = name.toLowerCase();
    const refuse = (message: string) =>
      new ValidationError(
        { part: "body", issues: [{ path: "/name", message }] },
        { message },
      );
    if (!BotService.NAME.test(name)) {
      throw refuse(
        "A bot's name is what a message mentions: 2 to 32 letters, digits or dashes, like Jarvis",
      );
    }
    if (this.reserved().includes(handle)) {
      throw refuse(`@${handle} is a built-in bot`);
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
    return { name, handle };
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
   * A project bot's sprite is a name of the gallery (#Q5811): any other is
   * refused with the list.
   */
  protected assertSprite(sprite: string): string {
    const name = sprite.trim().toLowerCase();
    if (BotSprites.isGallery(name)) return name;
    const message = `No sprite is named '${sprite}': pick one of ${BotSprites.NAMES.join(", ")}`;
    throw new ValidationError(
      { part: "body", issues: [{ path: "/sprite", message }] },
      { message },
    );
  }
}
