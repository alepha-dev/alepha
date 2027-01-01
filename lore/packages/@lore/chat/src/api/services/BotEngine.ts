import {
  AgentAccountService,
  AgentHostPlacementPreview,
  type AgentHostRef,
  type BuiltinBotOverride,
  BuiltinBotRegistry,
  HostJobPlacement,
  HostJobs,
  type PlacementHost,
  ProjectBotDirectory,
  type ProjectBotRef,
  ProjectSecurityService,
} from "@lore/core/api";
import {
  AGENT_IDS,
  AGENT_SPECS,
  type AgentAccount,
  agentSpecOf,
  agentSupportsChat,
  BotSprites,
  jobRepositoryOf,
  modelBelongsTo,
  type Project,
  projects,
} from "@lore/core/schemas";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";
import { NotFoundError } from "alepha/server";

import { type Bot, bots } from "../entities/bots.ts";
import { type ChatSession, chatSessions } from "../entities/chatSessions.ts";
import type {
  AssistantMachine,
  AssistantMachineAgent,
} from "../schemas/assistantSessionResourceSchema.ts";
import type { BotSource } from "../schemas/botResourceSchema.ts";
import type { BotUnavailable } from "../schemas/botUnavailableSchema.ts";

/**
 * Why a project or bot cannot run a host-backed chat session (#Q4891).
 */
export type BotEngineRefusalCode = BotUnavailable["code"];

/**
 * Resolved execution engine for `@lore` or a project bot (#Q4891, #Q5418).
 */
export interface BotEngineResolved {
  ok: true;
  host: AgentHostRef;
  account?: { id: string; name: string; agent: string };
  hostLogin?: boolean;
  agent: string;
  model?: string;
  source: BotSource;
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
  /**
   * `@lore`'s playbook and tools as the project overrode them in Settings >
   * Bots (#E240), or the registry's defaults: absent for a project bot,
   * whose row carries its own.
   */
  playbook?: string;
  tools?: string[];
}

/**
 * Structured refusal when a project or bot has no usable host engine.
 */
export interface BotEngineRefusal {
  ok: false;
  code: BotEngineRefusalCode;
  reason: string;
  /**
   * The machine it would run on, when what refuses comes after it: offline,
   * its agent signed out (#Q6746).
   */
  host?: AgentHostRef;
}

export type BotEngineResult = BotEngineResolved | BotEngineRefusal;

/**
 * A project's machines, read once for everything one request asks of them
 * (#Q6841): `refs` is what the engine and the machine picker read, `rows`
 * what the chooser of a machine does.
 */
export interface BotEngineHosts {
  refs: AgentHostRef[];
  rows: PlacementHost[];
}

/**
 * What a bot signs in with, before its machine is known: the machine's own
 * sign-in of a CLI, an account, or neither. `zeroAccounts`: the project has
 * no account at all, so the machine's first signed-in agent serves.
 */
export type BotEngineSignIn =
  | { kind: "host"; cli: string }
  | { kind: "account"; account: AgentAccount }
  | { kind: "none"; zeroAccounts: boolean }
  | { kind: "refused"; refusal: BotEngineRefusal };

/**
 * Resolves the host, agent account, CLI, model and source a chat session runs
 * with (#E202, #Q4891). Every later quest (`#Q4893` sessions, `#Q4898` float)
 * reads only this resolver so there is one source of truth for engine gating
 * and structured refusal reasons.
 */
export class BotEngine {
  protected readonly projects = $repository(projects);
  protected readonly bots = $repository(bots);
  protected readonly sessions = $repository(chatSessions);
  protected readonly builtinBots = $inject(BuiltinBotRegistry);
  protected readonly projectBots = $inject(ProjectBotDirectory);
  protected readonly hostJobs = $inject(HostJobs);
  protected readonly agentAccounts = $inject(AgentAccountService);
  protected readonly placement = $inject(HostJobPlacement);

  constructor() {
    // Where Prompts reads a job-mode bot's override (#E240): the `bots` rows
    // are Chat's, and Prompts never imports Chat.
    this.builtinBots.registerOverrides(async (projectId, handle) => {
      const row = await this.builtinOverride(projectId, handle);
      return row ? BotEngine.overrideOf(row) : undefined;
    });
    // Where core reads the name and sprite of the bot that signed a write
    // (#E251). A deleted bot is answered by id: what it wrote keeps its name.
    this.projectBots.register({
      byIds: async (ids) =>
        (
          await this.bots.findMany(
            { where: { id: { inArray: ids } } },
            { force: true },
          )
        ).map((row) => BotEngine.refOf(row)),
      live: async (projectId) =>
        (
          await this.bots.findMany({
            where: { projectId: { eq: projectId }, builtin: { eq: false } },
            orderBy: "name",
          })
        ).map((row) => BotEngine.refOf(row)),
    });
  }

  /**
   * A bot as core names and draws it.
   */
  public static refOf(row: Bot): ProjectBotRef {
    return {
      id: row.id,
      projectId: row.projectId,
      ...(row.handle ? { handle: row.handle } : {}),
      name: row.name,
      sprite: BotSprites.ofRow(row),
    };
  }

  /**
   * A built-in's override row as the run reads it (#E240): only what the
   * project set.
   */
  public static overrideOf(row: Bot): BuiltinBotOverride {
    return {
      ...(row.hostId ? { hostId: row.hostId } : {}),
      ...(row.agentAccountId ? { agentAccountId: row.agentAccountId } : {}),
      ...(row.agent ? { agent: row.agent } : {}),
      ...(row.model ? { model: row.model } : {}),
      ...(row.source ? { source: row.source } : {}),
      ...(row.prePrompt.trim() ? { playbook: row.prePrompt } : {}),
      ...(row.tools?.length ? { tools: row.tools } : {}),
    };
  }

  /**
   * Default source mode for a bot or `@lore`: `read` when the project
   * has a configured git remote (`jobRepositoryOf`), else `none`.
   */
  public static defaultSource(
    repositoryUrl?: string | null,
    repositoryProvider?: string | null,
  ): BotSource {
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
   * The project's override row of the built-in `handle` (#E240), or none
   * while it keeps the defaults.
   */
  public async builtinOverride(
    projectId: number,
    handle: string,
  ): Promise<Bot | undefined> {
    return this.bots.findOne({
      where: {
        projectId: { eq: projectId },
        handle: { eq: handle },
        builtin: { eq: true },
      },
    });
  }

  /**
   * The project's machines, for {@link of} and {@link machines} asked in one
   * request.
   */
  public async hostsOf(projectId: number): Promise<BotEngineHosts> {
    const rows = await this.placement.hostsOf(projectId);
    return { rows, refs: this.placement.refsOf(projectId, rows) };
  }

  /**
   * Resolves the host engine for a project's `@lore` (`agent` omitted) or for
   * a specific `bots` row. `@lore` takes its project override (#E240) where
   * a project bot takes its row: host, account, model, source, playbook and
   * tools. `hostId` is the machine a member picked for one session, over
   * the bot's own (#Q6746). `sessionHostId` is the machine a session that
   * started runs on (#E274): kept while it is the project's, so a session
   * never moves because another machine became less busy. `pickedAgent` is
   * the agent of that machine a member picked for the session (#Q6842).
   * `hosts`: the machines when the caller already holds them.
   */
  public async of(
    projectId: number,
    bot?: Pick<
      Bot,
      "hostId" | "agentAccountId" | "agent" | "model" | "source"
    > | null,
    hostId?: string,
    sessionHostId?: string,
    pickedAgent?: string,
    hosts?: BotEngineHosts,
  ): Promise<BotEngineResult> {
    if (bot) {
      return this.resolve(
        projectId,
        bot,
        hostId,
        sessionHostId,
        pickedAgent,
        hosts,
      );
    }
    const override = await this.builtinOverride(
      projectId,
      BuiltinBotRegistry.LORE,
    );
    return this.asLore(
      await this.resolve(
        projectId,
        override,
        hostId,
        sessionHostId,
        pickedAgent,
        hosts,
      ),
      override,
    );
  }

  /**
   * The engine that runs a conversation where it is open (#Q6800): its
   * machine and its CLI, whatever the bot is set to since. What is sent to it
   * only means something there: a decision on a card is a grant keyed on the
   * session's id. A bot whose new settings name another CLI, or do not fit
   * the machine, runs with the account and the model of the session's last
   * job. The member's next message moves the session.
   */
  public async ofOpened(
    session: Pick<
      ChatSession,
      | "projectId"
      | "sessionId"
      | "hostId"
      | "hostOverride"
      | "agentOverride"
      | "agentCli"
    >,
    bot?: Bot,
  ): Promise<BotEngineResult> {
    const { projectId, hostId } = session;
    const row =
      bot ?? (await this.builtinOverride(projectId, BuiltinBotRegistry.LORE));
    const hosts = await this.hostsOf(projectId);
    let result = await this.resolve(
      projectId,
      row,
      hostId,
      undefined,
      session.agentOverride,
      hosts,
    );
    if (!result.ok && result.code === "host_not_found") {
      // Asked again, a machine picked for the session or set on the bot is
      // refused too: it keeps its own reason.
      if (session.hostOverride) return result;
      if (row?.hostId === hostId) {
        return this.resolve(
          projectId,
          row,
          undefined,
          undefined,
          undefined,
          hosts,
        );
      }
      return {
        ...result,
        reason:
          "The machine this session runs on is no longer one this project may use: send your request again.",
      };
    }
    if (!result.ok || result.agent !== session.agentCli) {
      const [last] = await this.hostJobs.ofSubject(
        projectId,
        "chat_session",
        session.sessionId,
        1,
      );
      const account = last?.input.agentAccount?.id;
      result = await this.resolve(
        projectId,
        {
          ...(account
            ? { agentAccountId: account }
            : { agent: session.agentCli }),
          ...(last?.input.model ? { model: last.input.model } : {}),
          ...(row?.source ? { source: row.source } : {}),
        },
        hostId,
        undefined,
        undefined,
        hosts,
      );
    }
    return bot ? result : this.asLore(result, row);
  }

  /**
   * `@lore`'s engine with its playbook and its tools, the project's over the
   * registry's.
   */
  protected asLore(result: BotEngineResult, override?: Bot): BotEngineResult {
    if (!result.ok) return result;
    const defaults = this.builtinBots.get(BuiltinBotRegistry.LORE);
    const playbook =
      override?.prePrompt?.trim() || defaults?.defaultPlaybook?.trim();
    const tools = override?.tools?.length
      ? override.tools
      : defaults?.defaultTools;
    return {
      ...result,
      ...(playbook ? { playbook } : {}),
      ...(tools?.length ? { tools } : {}),
    };
  }

  /**
   * The engine of a member's session with a bot in `room`: on the machine
   * and with the agent they picked for it, if they did (#Q6746, #Q6842).
   */
  public async ofSession(
    room: { id: string; projectId: number },
    userId: string,
    bot?: Bot | null,
  ): Promise<BotEngineResult> {
    const session = await this.sessions.findOne({
      where: {
        roomId: { eq: room.id },
        userId: { eq: userId },
        agentKey: { eq: bot?.id ?? BuiltinBotRegistry.LORE },
      },
    });
    return this.of(
      room.projectId,
      bot,
      session?.hostOverride,
      session?.hostId,
      session?.agentOverride,
    );
  }

  /**
   * The project's machines a session may be started on (#Q6746), each with
   * what keeps it from taking one now. Empty with fewer than two that chat:
   * there is nothing to pick.
   */
  public machines(hosts: AgentHostRef[]): AssistantMachine[] {
    if (hosts.filter((it) => it.maxChatJobs != null).length < 2) return [];
    return hosts.map((host) => ({
      id: host.id,
      slug: host.slug,
      ...(host.maxChatJobs == null
        ? { blocked: "upgrade" as const }
        : host.offline
          ? { blocked: "offline" as const }
          : {}),
    }));
  }

  /**
   * The agents a new session may run on `host` besides `own`, the bot's
   * (#Q6842): signed in there, able to chat, with the models it has there.
   */
  public static machineAgents(
    host: AgentHostRef,
    own?: string,
  ): AssistantMachineAgent[] {
    return (host.hostAgents ?? [])
      .filter(
        (cli) =>
          cli !== own &&
          agentSupportsChat(cli) &&
          (!host.messageAgents || host.messageAgents.includes(cli)) &&
          !host.signedOutAgents?.includes(cli),
      )
      .map((agent) => ({ agent, models: BotEngine.modelsOf(host, agent) }))
      .filter((it) => it.models.length > 0);
  }

  /**
   * The models of `agent` on `host`: those the machine reports, else the
   * ones Lore knows.
   */
  public static modelsOf(
    host: AgentHostRef | undefined,
    agent: string,
  ): AssistantMachineAgent["models"] {
    const reported = host?.hostAgentModels?.[agent];
    if (reported?.length) {
      return reported.map((it) => ({ id: it.id, label: it.label ?? it.id }));
    }
    return (agentSpecOf(agent)?.models ?? []).map((it) => ({
      id: it.model,
      label: it.alias,
    }));
  }

  protected async resolve(
    projectId: number,
    bot?: Pick<
      Bot,
      "hostId" | "agentAccountId" | "agent" | "model" | "source"
    > | null,
    pickedHostId?: string,
    sessionHostId?: string,
    pickedAgent?: string,
    read?: BotEngineHosts,
  ): Promise<BotEngineResult> {
    // Another agent leaves the bot's account and its model, which are its own
    // agent's: it runs on the machine's sign-in (#Q6842).
    const agent = pickedAgent
      ? {
          agent: pickedAgent,
          ...(bot?.hostId ? { hostId: bot.hostId } : {}),
          ...(bot?.source ? { source: bot.source } : {}),
        }
      : bot;
    const project = await this.projects.findOne(
      { where: { id: { eq: projectId } } },
      { cache: { ttl: ProjectSecurityService.PROJECT_CACHE_TTL_MS } },
    );
    const held = read ?? (await this.hostsOf(projectId));
    const hosts = held.refs;
    // Read once whatever the number of machines asked (#Q6841), and only once
    // one of them is there to sign in on.
    let asked: Promise<BotEngineSignIn> | undefined;
    const signIn = () => (asked ??= this.signInOf(projectId, project, agent));

    // 1. Resolve Agent host.
    let host: AgentHostRef | undefined;
    if (pickedHostId) {
      host = hosts.find((it) => it.id === pickedHostId);
      if (!host) {
        return {
          ok: false,
          code: "host_not_found",
          reason:
            "The machine picked for this session is not one this project may use: start a new session on another machine.",
        };
      }
    } else if (agent?.hostId) {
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
      // A session that started stays where it runs while that machine is
      // the project's, offline included: it says so, and does not move.
      // Otherwise the chooser is asked, once, when the session starts.
      host = sessionHostId
        ? hosts.find((it) => it.id === sessionHostId)
        : undefined;
      if (!host) return this.choose(projectId, project, held, signIn, agent);
    }
    const result = await this.resolveOn(host, project, signIn, agent);
    return result.ok ? result : { ...result, host };
  }

  /**
   * The machine a new session starts on (#E274): among the Auto machines,
   * else the Spare ones, never a By name one, those that can run the bot's
   * agent with chat messages and its account, online, with a chat lane;
   * the least busy of them, a full one included, since a member waits for
   * the answer and a chat never waits in the shared queue.
   */
  protected async choose(
    projectId: number,
    project: Project | undefined,
    hosts: BotEngineHosts,
    signIn: () => Promise<BotEngineSignIn>,
    agent?: Pick<Bot, "model" | "source"> | null,
  ): Promise<BotEngineResult> {
    const pool = BotEngine.poolOf(hosts.refs);
    if (!pool.length) {
      return {
        ok: false,
        code: "no_host",
        reason:
          "No machine of this project takes new sessions: set one to Auto or Spare in Settings > Machines, or give this bot a machine.",
      };
    }
    const fits: BotEngineResolved[] = [];
    let refusal: BotEngineRefusal | undefined;
    for (const host of pool) {
      const result = await this.resolveOn(host, project, signIn, agent);
      if (result.ok) fits.push(result);
      else refusal ??= { ...result, host };
    }
    if (!fits.length) return refusal!;
    const survey = await this.placement.survey(
      {
        projectId,
        kind: "agent",
        input: AgentHostPlacementPreview.inputOf("chat", fits[0]!.agent, {}),
      },
      await this.placement.snapshot(projectId, hosts.rows),
    );
    const rank = (host: AgentHostRef) =>
      survey.findIndex((it) => it.machineId === host.id);
    // A chat lane of 0 takes no session: it would wait there forever.
    const usable = fits.filter((it) => (survey[rank(it.host)]?.width ?? 1) > 0);
    if (!usable.length) {
      return {
        ok: false,
        code: "no_host",
        reason:
          "No machine that can run this bot has a chat lane: widen one with bay set runners:lanes.chat.",
      };
    }
    // Online is the link open now, as the queue reads it: a machine whose
    // link closed a moment ago is not yet marked offline.
    const online = usable.filter((it) => survey[rank(it.host)]?.online);
    if (!online.length) {
      return {
        ok: false,
        code: "host_offline",
        reason:
          "Every machine that can run this bot is offline right now: start one again, or give this bot a machine.",
        host: usable[0]!.host,
      };
    }
    return online.sort(
      (a, b) =>
        BotEngine.tierOf(a.host) - BotEngine.tierOf(b.host) ||
        rank(a.host) - rank(b.host),
    )[0]!;
  }

  /**
   * The machines a session that names none may start on (#E274): the Auto
   * ones, then the Spare ones, each oldest first.
   */
  public static poolOf(hosts: AgentHostRef[]): AgentHostRef[] {
    return hosts
      .filter((host) => (host.newRuns ?? "auto") !== "named")
      .sort(
        (a, b) =>
          BotEngine.tierOf(a) - BotEngine.tierOf(b) ||
          Date.parse(a.addedAt ?? "") - Date.parse(b.addedAt ?? ""),
      );
  }

  protected static tierOf(host: AgentHostRef): number {
    return host.newRuns === "spare" ? 1 : 0;
  }

  /**
   * The machines a bot with no machine of its own may run on, as one host
   * for the checks of its settings (#E274): what any of them has, an agent
   * signed out only when it is on every one. Undefined without any.
   */
  public static poolHost(hosts: AgentHostRef[]): AgentHostRef | undefined {
    const pool = BotEngine.poolOf(hosts);
    if (!pool.length) return undefined;
    const union = (pick: (host: AgentHostRef) => string[] | undefined) => {
      const lists = pool.map(pick);
      return lists.some((it) => it === undefined)
        ? undefined
        : [...new Set(lists.flatMap((it) => it ?? []))];
    };
    const models: NonNullable<AgentHostRef["hostAgentModels"]> = {};
    for (const host of pool) {
      for (const [cli, list] of Object.entries(host.hostAgentModels ?? {})) {
        const known = new Set((models[cli] ?? []).map((it) => it.id));
        models[cli] = [
          ...(models[cli] ?? []),
          ...list.filter((it) => !known.has(it.id)),
        ];
      }
    }
    const agents = union((host) => host.agents);
    const messageAgents = union((host) => host.messageAgents);
    const signedOut = pool
      .map((host) => host.signedOutAgents ?? [])
      .reduce((a, b) => a.filter((cli) => b.includes(cli)));
    return {
      id: pool[0]!.id,
      slug: "auto",
      ...(agents ? { agents } : {}),
      ...(messageAgents ? { messageAgents } : {}),
      ...(signedOut.length ? { signedOutAgents: signedOut } : {}),
      ...(Object.keys(models).length ? { hostAgentModels: models } : {}),
    };
  }

  /**
   * The rest of the engine once its machine is known: the account or the
   * host's own sign-in, the CLI, the model and the source.
   */
  protected async resolveOn(
    host: AgentHostRef,
    project: Project | undefined,
    signIn: () => Promise<BotEngineSignIn>,
    agent?: Pick<Bot, "model" | "source"> | null,
  ): Promise<BotEngineResult> {
    if (host.offline) {
      return {
        ok: false,
        code: "host_offline",
        reason: `Agent host "${host.slug}" is offline right now: start it again, or choose another machine.`,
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
    const found = await signIn();
    if (found.kind === "refused") return found.refusal;
    const account = found.kind === "account" ? found.account : undefined;
    let hostLoginCli = found.kind === "host" ? found.cli : undefined;
    if (found.kind === "none") {
      // 3) zero-account fallback to first signed-in chat-capable host agent.
      hostLoginCli = found.zeroAccounts
        ? (host.hostAgents ?? []).find(
            (cli) =>
              agentSupportsChat(cli) &&
              (!host.messageAgents || host.messageAgents.includes(cli)) &&
              !host.signedOutAgents?.includes(cli),
          )
        : undefined;
      if (!hostLoginCli) {
        return {
          ok: false,
          code: "no_account",
          reason: `This project has no default agent account for chat: add a ${BotEngine.supportedAgentNames()} account in Settings > Accounts or sign in a host agent.`,
        };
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
          ? `${name} cannot hold a chat session: chat requires ${BotEngine.supportedAgentNames()}.`
          : `Agent account "${account!.name}" runs ${name}, which cannot hold a chat session: chat requires ${BotEngine.supportedAgentNames()}.`,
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
    const source: BotSource =
      agent?.source ??
      BotEngine.defaultSource(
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
   * What the bot signs in with on any machine: its own CLI or account, else
   * the project's defaults (#Q4914, #Q5418):
   *
   * 1. the project's default host agent if chat-capable,
   * 2. the project's default agent account,
   * 3. neither, and the machine decides.
   */
  protected async signInOf(
    projectId: number,
    project: Project | undefined,
    agent?: Pick<Bot, "agentAccountId" | "agent"> | null,
  ): Promise<BotEngineSignIn> {
    const cli = agent?.agent?.trim();
    if (cli) return { kind: "host", cli };
    if (agent?.agentAccountId) {
      let account: AgentAccount;
      try {
        account = await this.agentAccounts.find(
          projectId,
          agent.agentAccountId,
        );
      } catch (error) {
        if (error instanceof NotFoundError) {
          return {
            kind: "refused",
            refusal: {
              ok: false,
              code: "account_not_found",
              reason:
                "This agent's configured agent account is no longer available to the project.",
            },
          };
        }
        throw error;
      }
      if (account.revokedAt) {
        return {
          kind: "refused",
          refusal: {
            ok: false,
            code: "account_revoked",
            reason: `The agent account "${account.name}" is revoked: pick another one.`,
          },
        };
      }
      return { kind: "account", account };
    }
    const defaultAgent = project?.defaultAgent ?? undefined;
    if (defaultAgent && agentSupportsChat(defaultAgent)) {
      return { kind: "host", cli: defaultAgent };
    }
    const account = await this.agentAccounts.defaultFor(projectId);
    if (account) return { kind: "account", account };
    return {
      kind: "none",
      zeroAccounts: await this.hasZeroAccounts(projectId, project),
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
