import { randomUUID } from "node:crypto";

import {
  type AgentBuiltinRun,
  type AgentBuiltinStarted,
  AgentAccountService,
  type AgentHostRef,
  type AgentJobRequest,
  AgentJobs,
  BuiltinBotRegistry,
  CodeForgeRegistry,
  type AgentRunOption,
  type AgentRunPick,
  type AgentRunResolved,
  type AgentWriteRulesRequest,
  type HostJobSummary,
  HostJobs,
  JobKeyService,
  ProjectSecurityService,
} from "@lore/core/api";
import {
  AGENT_IDS,
  AGENT_JOB_MAX_TIMEOUT_SECONDS,
  AGENT_JOB_MIN_TIMEOUT_SECONDS,
  AGENT_JOB_PROMPT_MAX_CHARS,
  AGENT_JOB_TIMEOUT_SECONDS,
  AGENT_SPECS,
  type AgentAccount,
  AgentAskPolicy,
  agentSpecOf,
  agentSupportsChat,
  agentSupportsSessions,
  DEFAULT_AGENT,
  type HostJobSource,
  type HostJobToolModel,
  isGitHubRepository,
  jobRepositoryOf,
  projects,
  questFlowBranchOf,
  batchBranchOf,
  scratchBranchOf,
} from "@lore/core/schemas";
import { $inject, Alepha, AlephaError } from "alepha";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { BadRequestError, ForbiddenError } from "alepha/server";

import { PromptRulesError } from "../errors/PromptRulesError.ts";
import { AgentRunPreamble } from "./AgentRunPreamble.ts";

/**
 * The agent job (#Q3986, light since #Q4222): a prompt, an agent CLI, a model
 * and a workspace, run on the project's Agent host through the host job
 * foundation (`HostJobs`, Ship's queue). Core's since #E171, so it depends on
 * no feature module and needs no repository.
 *
 * Lore's side, all here:
 * - the job's input: the rendered prompt, the agent and its model, the
 *   workspace, a timeout clamped to {@link MAX_TIMEOUT_SECONDS}, and the job
 *   key's pins (the quest, feedback items or epic it is about). The key
 *   itself is minted when the host pulls the spec, owned by whoever started
 *   the job, and reaches Lore's MCP only;
 * - the guard on chains: a job started with a job key records that key's
 *   job as its parent, and a chain never holds two agent jobs, so an agent
 *   cannot start its successor, with one hop open (#Q4229): a triage's
 *   quest built by an automation, once ({@link chainAllows});
 * - the gate on outside text: an untrusted request never starts;
 * - the job's source (#E173): none, read or write, its workspace and its
 *   branch, and the preamble that says where the code is, rendered once the
 *   source is settled ({@link sourceOf}).
 *
 * Nothing of the agent's output is read. The job succeeds or fails by its
 * exit code; what the agent did is what it wrote to Lore.
 */
export class AgentJobService {
  /**
   * A job's time when the request names none: every agent job's 4 h
   * (#Q4439).
   */
  public static readonly DEFAULT_TIMEOUT_SECONDS = AGENT_JOB_TIMEOUT_SECONDS;

  /**
   * The most time a request gets, whatever it asks.
   */
  public static readonly MAX_TIMEOUT_SECONDS = AGENT_JOB_MAX_TIMEOUT_SECONDS;

  /**
   * The least, so a cold CLI has time to start.
   */
  public static readonly MIN_TIMEOUT_SECONDS = AGENT_JOB_MIN_TIMEOUT_SECONDS;

  protected readonly log = $logger();
  protected readonly alepha = $inject(Alepha);
  protected readonly port = $inject(HostJobs);
  protected readonly keys = $inject(JobKeyService);
  protected readonly preamble = $inject(AgentRunPreamble);
  protected readonly bots = $inject(BuiltinBotRegistry);
  protected readonly projects = $repository(projects);
  protected readonly agentJobs = $inject(AgentJobs);
  protected readonly accounts = $inject(AgentAccountService);

  constructor() {
    // The runner of core's port (#E175): Plan reaches it through
    // `AgentJobs`, never through this class.
    this.agentJobs.register(this);
  }

  protected builtins?: (
    request: AgentBuiltinRun,
  ) => Promise<AgentBuiltinStarted>;

  /**
   * Runs a registered built-in by its key, as `PromptRunService` runs any
   * prompt, on behalf of `startedBy` (#Q5101): the lander's landing job.
   * `PromptTriggers` registers the run ({@link registerBuiltins}), this
   * class being one `PromptRunService` injects.
   */
  public async runBuiltin(
    request: AgentBuiltinRun,
  ): Promise<AgentBuiltinStarted> {
    if (!this.builtins) {
      throw new AlephaError("No built-in prompt runner is registered");
    }
    return await this.builtins(request);
  }

  public registerBuiltins(
    run: (request: AgentBuiltinRun) => Promise<AgentBuiltinStarted>,
  ): void {
    this.builtins = run;
  }

  /**
   * Starts an agent job on the project's Agent host.
   */
  public async start(request: AgentJobRequest): Promise<HostJobSummary> {
    const { host, agent, account, hostLogin } =
      request.resolved ??
      (await this.resolve(request.projectId, {
        ...(request.host ? { host: request.host } : {}),
        ...(request.agentAccount ? { agentAccount: request.agentAccount } : {}),
        ...(request.agent ? { agent: request.agent } : {}),
      }));
    // Chat lane jobs require a chat-capable agent (Claude or Copilot,
    // #Q4891, #Q4892).
    if (request.lane === "chat" && !agentSupportsChat(agent)) {
      throw new BadRequestError(AgentJobService.noChatFor(agent));
    }
    if (
      !agentSupportsSessions(agent) &&
      (request.output === "json" || request.session)
    ) {
      throw new BadRequestError(AgentJobService.noChatFor(agent));
    }
    if (request.untrusted) {
      // Text from outside the team reaches no agent before a member trusted
      // it (#Q4216, #Q4233); the callers leave such items out, and this is
      // the floor under them.
      throw new ForbiddenError(
        "Untrusted input never reaches an agent: a member must trust it first",
      );
    }
    const parent = request.startedByJobId ?? (await this.callerJob());
    if (parent && !(await this.chainAllows(parent, request))) {
      throw new ForbiddenError(
        "An agent job's output cannot start another agent job of its chain",
      );
    }
    const repository =
      request.repository === undefined
        ? await this.repositoryOf(request.projectId)
        : (request.repository ?? undefined);
    const source = this.sourceOf(request, repository !== undefined);
    if (source.mode !== "none") {
      if (!repository) {
        throw new BadRequestError(
          "A read or write job needs the project's repository: set its Repository URL to a git remote (https://..., ssh://... or user@host:path) in the project's settings",
        );
      }
      // A pull request ref is supported on GitHub and Lore Git (#Q4644, #Q5442):
      // refused here for other forges before anything is queued.
      if (source.ref?.startsWith("pull/") && !isGitHubRepository(repository)) {
        const project = await this.projectOf(request.projectId);
        if (project?.repositoryProvider !== "lore") {
          throw new BadRequestError(
            `${source.ref} is a pull request ref, and ${repository} is not on GitHub or Lore`,
          );
        }
      }
    }
    // Every write job works on a Quest Flow branch (#Q5776): `e/<n>` for an
    // epic, `q/<id>` for one quest, or the branch its caller names
    // (`lore/land`). A run of a prompt that works a batch of quests (#Q5816)
    // works on one `b/<job>`, recorded on each quest it accepts; any other
    // job on several quests, or none yet, starts on a local scratch branch
    // it never pushes.
    const id = randomUUID();
    const jobName = `job-${id.slice(0, 8)}`;
    const projectForPreamble =
      request.lane === "chat"
        ? undefined
        : await this.projectOf(request.projectId);
    if (
      source.mode === "write" &&
      !source.branch &&
      !source.ref?.startsWith("pull/")
    ) {
      const quest = this.oneQuest(request);
      source.branch =
        request.epicNumber !== undefined
          ? questFlowBranchOf({ kind: "epic", number: request.epicNumber })
          : quest !== undefined
            ? questFlowBranchOf({ kind: "quest", shortId: quest })
            : request.batchBranch
              ? batchBranchOf(id)
              : scratchBranchOf(jobName);
    }
    // A job neither on one quest nor naming a workspace gets one of its own,
    // whatever its source (#Q4587): a shared default made two unrelated jobs
    // wait on one lock, a 45-minute work run holding back the next triage.
    // The prompts that mean to share one name it (`triage`, `review`...).
    const workspace =
      request.workspace ??
      (request.questNumber !== undefined && this.oneQuest(request) !== undefined
        ? `q${request.questNumber}`
        : jobName);
    const verifyCommand =
      source.mode === "write" &&
      projectForPreamble?.repositoryProvider === "lore"
        ? await this.verifyCommandOf(request.projectId)
        : undefined;
    const memory =
      request.lane === "chat"
        ? undefined
        : await this.memoryOf(request, projectForPreamble?.createdBy);
    const prompt =
      request.lane === "chat"
        ? request.prompt
        : this.preamble.place(
            request.prompt,
            this.preamble.render(
              source,
              repository,
              projectForPreamble?.repositoryProvider ?? undefined,
              AgentAskPolicy.mayAsk({
                mode: source.mode,
                ...(request.questNumber !== undefined
                  ? { questNumber: request.questNumber }
                  : {}),
                ...(request.epicNumber !== undefined
                  ? { epicNumber: request.epicNumber }
                  : {}),
                ...(request.record?.prompt
                  ? { prompt: request.record.prompt }
                  : {}),
                ...(request.subjectType
                  ? { subjectType: request.subjectType }
                  : {}),
              }),
              verifyCommand,
              memory,
            ),
          );
    if (request.rules && (prompt?.length ?? 0) > AGENT_JOB_PROMPT_MAX_CHARS) {
      throw new PromptRulesError(
        `The final prompt has ${prompt!.length} characters with the rules of ${request.rules}, over the ${AGENT_JOB_PROMPT_MAX_CHARS} a job may hold: shorten them`,
      );
    }
    return this.port.start({
      id,
      projectId: request.projectId,
      // None when the run names none (#E274): the shared queue places it.
      ...(host ? { machineId: host.id } : {}),
      kind: "agent",
      startedBy: request.startedBy,
      startedByJobId: parent,
      ...(request.byHand && !parent ? { byHand: true } : {}),
      subjectType: request.subjectType,
      subjectId: request.subjectId,
      ...(request.bot ? { bot: request.bot } : {}),
      ...(request.record
        ? {
            prompt: request.record.prompt,
            args: request.record.args,
            cause: request.record.cause,
            ...(request.record.promptHash
              ? { promptHash: request.record.promptHash }
              : {}),
          }
        : {}),
      input: {
        agent,
        ...(hostLogin ? { hostLogin: true } : {}),
        ...(account ? { agentAccount: account } : {}),
        ...(request.model ? { model: request.model } : {}),
        workspace,
        prompt,
        source,
        // A chat keeps its lane, one that writes included (#Q6491): an open
        // conversation neither takes the write slot nor holds back a Bay
        // upgrade. Any other write source runs in the write lane, and any
        // other job in the lane its caller names (#Q4586), else what it
        // asked for.
        lane:
          source.mode === "write" && request.lane !== "chat"
            ? "write"
            : (request.lane ??
              ((request.source?.mode ?? request.defaultSource) === "write"
                ? "write"
                : "read")),
        ...(request.output ? { output: request.output } : {}),
        ...(request.session
          ? { session: request.session }
          : request.record && agentSupportsSessions(agent)
            ? { session: { id: randomUUID() } }
            : {}),
        timeoutSeconds: this.timeoutOf(request.timeoutSeconds),
        ...(request.record?.title || request.covers
          ? {
              about: {
                ...(request.record?.title
                  ? { title: request.record.title }
                  : {}),
                ...request.covers,
              },
            }
          : {}),
        // Within the job's own time (#Q4718): a window past it never fires.
        ...(request.idleSeconds
          ? {
              idleSeconds: Math.min(
                Math.max(Math.round(request.idleSeconds), 60),
                this.timeoutOf(request.timeoutSeconds),
              ),
            }
          : {}),
        key: {
          ...(request.questNumber === undefined
            ? {}
            : { questId: request.questNumber }),
          ...(request.feedbackNumber === undefined
            ? {}
            : { feedbackId: request.feedbackNumber }),
          ...(request.feedbackNumbers?.length
            ? { feedbackIds: request.feedbackNumbers }
            : {}),
          ...(request.epicNumber === undefined
            ? {}
            : { epicId: request.epicNumber }),
          ...(request.errorId === undefined
            ? {}
            : { errorId: request.errorId }),
          ...(request.chatRoomId === undefined
            ? {}
            : { chatRoomId: request.chatRoomId }),
          ...(request.chatSessionId === undefined
            ? {}
            : { chatSessionId: request.chatSessionId }),
          ...(request.chatAgentId === undefined
            ? {}
            : { chatAgentId: request.chatAgentId }),
          ...(request.allowedTools?.length
            ? { allowedTools: request.allowedTools }
            : {}),
          ...(request.pipeline ? { pipeline: request.pipeline } : {}),
          ...(request.rehearsal ? { rehearsal: true } : {}),
        },
      },
    });
  }

  /**
   * The job's source (#E173, the epic's review items 2 and 4): what the
   * request asks, else its default (`write` for a quest's build, `read`
   * otherwise), every read at the default branch unless it names a ref. A
   * default on a project with no GitHub repository is `none`, where the run
   * works from Lore as before; a source the request asks for is kept, and
   * refused by {@link start} when the project cannot have it.
   */
  public sourceOf(
    request: Pick<AgentJobRequest, "source" | "defaultSource">,
    hasRepository: boolean,
  ): HostJobSource {
    if (request.source) {
      return {
        mode: request.source.mode,
        ...(request.source.ref ? { ref: request.source.ref } : {}),
        ...(request.source.branch && request.source.mode === "write"
          ? { branch: request.source.branch }
          : {}),
        ...(request.source.resume &&
        request.source.mode === "write" &&
        request.source.branch
          ? { resume: true }
          : {}),
        ...(request.source.disposable &&
        request.source.mode === "write" &&
        request.source.branch
          ? { disposable: true }
          : {}),
      };
    }
    if (!hasRepository) return { mode: "none" };
    return { mode: request.defaultSource ?? "read" };
  }

  /**
   * What the job's bot remembers (#Q5993), as the member the job runs as: the
   * owner of its key. A memory that cannot be read never stops a run, and a
   * later write is refused until the bot has seen it.
   */
  protected async memoryOf(
    request: AgentJobRequest,
    projectOwner: string | undefined,
  ): Promise<string | undefined> {
    const userId = request.startedBy ?? projectOwner;
    if (!request.bot || !userId) return undefined;
    try {
      return await this.bots.memoryOf({
        projectId: request.projectId,
        handle: request.bot,
        userId,
      });
    } catch (error) {
      this.log.warn("A bot's memory could not be read for its job", {
        projectId: request.projectId,
        bot: request.bot,
        error,
      });
      return undefined;
    }
  }

  /**
   * The quest a job is on, when it is on one quest and nothing else: its
   * branch is `q/<id>` and its workspace `q<n>`.
   */
  protected oneQuest(request: AgentJobRequest): number | undefined {
    if (
      request.questNumber === undefined ||
      request.epicNumber !== undefined ||
      request.feedbackNumber !== undefined ||
      request.feedbackNumbers?.length
    ) {
      return undefined;
    }
    return request.questNumber;
  }

  /**
   * The project's row for what a run is resolved from (its default host,
   * account and agent, its repository, its merge policy): read through the
   * project cache, as `ProjectSecurityService` reads it, so the four or five
   * reads one run resolves cost one statement (#Q5352). A write through the
   * repository clears the cache at once.
   */
  protected projectOf(projectId: number) {
    return this.projects.findOne(
      { where: { id: { eq: projectId } } },
      { cache: { ttl: ProjectSecurityService.PROJECT_CACHE_TTL_MS } },
    );
  }

  /**
   * The project's `verify` command (#Q5851, #Q6183), for a write job's
   * preamble.
   */
  protected async verifyCommandOf(
    projectId: number,
  ): Promise<string | undefined> {
    const forge = this.alepha.inject(CodeForgeRegistry).get("lore");
    const config = await forge
      ?.projectConfig?.(projectId)
      .catch(() => undefined);
    return config?.verify;
  }

  /**
   * What a chat session that writes is told of its worktree (#Q6491), for
   * `ChatHostPreamble`, which cannot reach this package.
   */
  public async writeRules(request: AgentWriteRulesRequest): Promise<string[]> {
    const project = await this.projectOf(request.projectId);
    return this.preamble.chatWriteRules(
      { mode: "write", branch: request.branch },
      jobRepositoryOf(project?.repositoryUrl, {
        provider: project?.repositoryProvider,
      }),
      project?.repositoryProvider ?? undefined,
      project?.repositoryProvider === "lore"
        ? await this.verifyCommandOf(request.projectId)
        : undefined,
    );
  }

  public async repositoryOf(projectId: number): Promise<string | undefined> {
    const project = await this.projectOf(projectId);
    return jobRepositoryOf(project?.repositoryUrl, {
      provider: project?.repositoryProvider,
    });
  }

  /**
   * The host, agent account and agent a run uses (#Q4636): the host it
   * names, else none (#E274), the run then waiting in the project's shared
   * queue for a machine that fits it; the account it names, else the
   * project's default one. The account decides the agent CLI. A named host
   * or account that is not the project's is refused before anything is
   * queued, and so is an agent no machine taking new runs could run. A
   * project with no account at all runs the first signed-in agent of its
   * machines, Auto ones first, written on the job so every machine that
   * takes it runs the same one.
   */
  public async resolve(
    projectId: number,
    run: AgentRunPick,
  ): Promise<AgentRunResolved> {
    if (run.agent && run.agentAccount) {
      throw new BadRequestError(
        "Choose either an agent account or a host agent, not both",
      );
    }
    const hosts = await this.port.agentHosts(projectId, {
      includeStopping: false,
    });
    if (!hosts.length) {
      throw new ForbiddenError(
        "This project has no Agent host: make one of its hosts an Agent host first",
      );
    }
    if (run.host) {
      const host = hosts.find(
        (it) => it.slug === run.host || it.id === run.host,
      );
      if (!host) {
        throw new BadRequestError(
          `No Agent host "${run.host}" in this project: it has ${hosts.map((it) => it.slug).join(", ")}`,
        );
      }
      return this.resolveOn(projectId, run, [host], host);
    }
    const pool = AgentJobService.poolOf(hosts);
    if (!pool.length) {
      throw new BadRequestError(
        `No machine of this project takes new runs: set one to Auto or Spare, or name one of ${hosts.map((it) => it.slug).join(", ")}`,
      );
    }
    return this.resolveOn(projectId, run, pool);
  }

  /**
   * The machines a run that names none may go to (#E274): the Auto ones,
   * then the Spare ones, each online first, then oldest first.
   */
  public static poolOf(hosts: AgentHostRef[]): AgentHostRef[] {
    const rank = (host: AgentHostRef) =>
      (host.newRuns === "spare" ? 2 : 0) + (host.offline ? 1 : 0);
    return hosts
      .filter((host) => host.newRuns !== "named")
      .sort(
        (a, b) =>
          rank(a) - rank(b) ||
          Date.parse(a.addedAt ?? "") - Date.parse(b.addedAt ?? ""),
      );
  }

  /**
   * The account and agent of a run on these machines: one when it names
   * its host (`host`), else those that could take it.
   */
  protected async resolveOn(
    projectId: number,
    run: AgentRunPick,
    pool: AgentHostRef[],
    host?: AgentHostRef,
  ): Promise<AgentRunResolved> {
    // Explicit host-login run (#Q4879): any registered agent on the host's own
    // sign-in, with no project agent account.
    if (run.agent) return this.hostLogin(pool, run.agent, host);
    // The project's default is a host agent (#Q4914): a run that names
    // neither an account nor an agent takes it, checked like a named one.
    if (!run.agentAccount) {
      const defaultAgent = await this.accounts.defaultAgentOf(projectId);
      if (defaultAgent) return this.hostLogin(pool, defaultAgent, host);
    }
    let account: AgentAccount | undefined;
    if (run.agentAccount) {
      account = await this.accounts.find(projectId, run.agentAccount);
      if (account.revokedAt) {
        throw new BadRequestError(
          `The agent account "${account.name}" is revoked: pick another one`,
        );
      }
    } else {
      account = await this.accounts.defaultFor(projectId);
    }
    // Zero-account project fallback (#Q4879): when neither an account nor a
    // host agent was named and the project genuinely has no agent accounts
    // (never silently bypassing a revoked or deleted default account), use the
    // first signed-in host agent of its machines, in the pool's order.
    if (!account && !run.agentAccount) {
      const first = pool.find((it) => it.hostAgents?.length);
      if (first && (await this.hasZeroAccounts(projectId))) {
        const agent = first.hostAgents![0]!;
        return {
          ...(host ? { host } : {}),
          agent,
          hostLogin: true,
          ...AgentJobService.modelsOf(pool, agent),
        };
      }
    }
    const agent = account?.agent ?? AgentJobService.DEFAULT_AGENT;
    const fits = pool.filter((it) => !it.agents || it.agents.includes(agent));
    if (!fits.length) {
      throw new BadRequestError(
        pool.length === 1
          ? `Host "${pool[0]!.slug}" reports no ${agent} agent: it has ${pool[0]!.agents?.length ? pool[0]!.agents.join(", ") : "none"}`
          : `No machine that takes new runs reports a ${agent} agent: ${pool.map((it) => `${it.slug} has ${it.agents?.length ? it.agents.join(", ") : "none"}`).join("; ")}`,
      );
    }
    return {
      ...(host ? { host } : {}),
      agent,
      ...(account ? { account: { id: account.id, name: account.name } } : {}),
      ...AgentJobService.modelsOf(fits, agent),
    };
  }

  /**
   * A run on a machine's own sign-in of `agent`, `<Agent> (host)`: refused
   * for an agent Lore does not know, or one no machine of the pool reports
   * signed in.
   */
  protected hostLogin(
    pool: AgentHostRef[],
    agent: string,
    host?: AgentHostRef,
  ): AgentRunResolved {
    const spec = agentSpecOf(agent);
    if (!spec) {
      throw new BadRequestError(
        `Unknown agent "${agent}": expected one of ${AGENT_IDS.join(", ")}`,
      );
    }
    const why = (it: AgentHostRef) =>
      it.agents && !it.agents.includes(agent)
        ? `Host "${it.slug}" reports no ${agent} agent: it has ${it.agents.length ? it.agents.join(", ") : "none"}`
        : it.signedOutAgents?.includes(agent)
          ? `${spec.name} is signed out on "${it.slug}"${spec.signInCommand ? `: run ${spec.signInCommand}` : ""}`
          : undefined;
    const fits = pool.filter((it) => !why(it));
    if (!fits.length) {
      throw new BadRequestError(
        pool.length === 1
          ? why(pool[0]!)!
          : `No machine that takes new runs can run ${spec.name}: ${pool.map((it) => why(it)).join("; ")}`,
      );
    }
    return {
      ...(host ? { host } : {}),
      agent,
      hostLogin: true,
      ...AgentJobService.modelsOf(fits, agent),
    };
  }

  /**
   * The models of `agent` the machines report, together, each once.
   */
  public static modelsOf(
    hosts: AgentHostRef[],
    agent: string,
  ): { models?: HostJobToolModel[] } {
    const seen = new Map<string, HostJobToolModel>();
    for (const host of hosts) {
      for (const model of host.hostAgentModels?.[agent] ?? []) {
        if (!seen.has(model.id)) seen.set(model.id, model);
      }
    }
    return seen.size ? { models: [...seen.values()] } : {};
  }

  /**
   * True only when the project has no agent accounts at all (including
   * revoked ones) and no saved default account id (#Q4879). A revoked or
   * deleted default account must never silently fall back to `<Agent> (host)`.
   */
  protected async hasZeroAccounts(projectId: number): Promise<boolean> {
    const existing = await this.accounts.list(projectId);
    if (existing.length > 0) return false;
    const project = await this.projectOf(projectId);
    return !project?.defaultAgentAccountId;
  }

  /**
   * What a bot's JSON or session run says on an agent that runs
   * stream jobs only (#Q4648, #Q4666).
   */
  public static noChatFor(agent: string): string {
    const name = agentSpecOf(agent)?.name ?? agent;
    const supported = AGENT_IDS.filter((id) => agentSupportsChat(id))
      .map((id) => AGENT_SPECS[id].name)
      .join(" or ");
    return `This account runs ${name}; bots need ${supported || "an agent with sessions"} for now`;
  }

  /**
   * The agent CLI a job runs when the project has no agent account, on a
   * host that does not announce them: Claude Code.
   */
  public static readonly DEFAULT_AGENT = DEFAULT_AGENT;

  /**
   * What a run may pick from (#Q4223): each available Agent host of the
   * project, with the agent the project's default runs: its host agent
   * (#Q4914), else its default account's, else the host's first signed-in
   * host agent when the project has no account (#Q4879).
   */
  public async choices(projectId: number): Promise<AgentRunOption[]> {
    const hosts = await this.port.agentHosts(projectId, {
      includeStopping: false,
    });
    const available = hosts.filter((host) => host.status === "available");
    if (available.length === 0) return [];
    const defaultAgent = await this.accounts.defaultAgentOf(projectId);
    if (defaultAgent) {
      return available.map((host) => ({
        host: host.slug,
        agent: defaultAgent,
      }));
    }
    const defaultAccount = await this.accounts.defaultFor(projectId);
    const fallbackToHost =
      !defaultAccount && (await this.hasZeroAccounts(projectId));
    return available.map((host) => ({
      host: host.slug,
      agent:
        defaultAccount?.agent ??
        (fallbackToHost ? host.hostAgents?.[0] : undefined) ??
        AgentJobService.DEFAULT_AGENT,
    }));
  }

  /**
   * The tools a bot may start a job through, as its member (#Q5093):
   * a prompt run, Land now (#Q5101) and free text on a host (#Q5795).
   */
  public static readonly CHAT_STARTS: ReadonlySet<string> = new Set([
    "prompt_run",
    "job_landing_now",
    "agent_run",
  ]);

  /**
   * The time a job runs under: what it asks, within
   * {@link MIN_TIMEOUT_SECONDS} and {@link MAX_TIMEOUT_SECONDS}.
   */
  public timeoutOf(asked?: number): number {
    if (asked === undefined) return AgentJobService.DEFAULT_TIMEOUT_SECONDS;
    return Math.min(
      Math.max(Math.round(asked), AgentJobService.MIN_TIMEOUT_SECONDS),
      AgentJobService.MAX_TIMEOUT_SECONDS,
    );
  }

  /**
   * The chain rule (#Q4277): a chain holds at most two agent jobs, whatever
   * started the first, a member by hand or a trigger. The second is always
   * started by a trigger (an event the first job's output raised), and its
   * own events start nothing. A job key never starts a job by hand, except a
   * bot's own call to one of {@link CHAT_STARTS}, under its member's
   * rights (#Q5087, #Q5093).
   */
  public async chainAllows(
    parentId: string,
    request: Pick<AgentJobRequest, "record">,
  ): Promise<boolean> {
    if (this.keys.chatCall()) {
      const key = await this.keys.current();
      if (this.keys.isChatCallTo(key, AgentJobService.CHAT_STARTS)) {
        return true;
      }
    }
    if (!(await this.port.chainHolds(parentId, "agent"))) return true;
    if (!request.record || request.record.cause.kind === "hand") return false;
    const parent = await this.port.get(parentId);
    if (parent?.kind !== "agent") return false;
    return (
      !parent.startedByJobId ||
      !(await this.port.chainHolds(parent.startedByJobId, "agent"))
    );
  }

  /**
   * The job whose key made the current request, if a job key made it: an
   * agent calling Lore's MCP to start a job is that job's child, whatever
   * the caller passed (#Q4222).
   */
  protected async callerJob(): Promise<string | undefined> {
    const request = this.alepha.store.get("alepha.http.request") as
      | { user?: UserAccountToken }
      | undefined;
    const key = await this.keys.scopeOf(request?.user);
    return key?.jobId;
  }
}
