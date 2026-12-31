import { $inject, AlephaError } from "alepha";
import type { UserAccountToken } from "alepha/security";

import { AgentJobsUnavailableError } from "../errors/AgentJobsUnavailableError.ts";
import type { HostJobToolModel } from "../schemas/hostInventoryJobsSchema.ts";
import type { HostJobSource } from "../schemas/hostJobInputSchema.ts";
import type { PromptJobArg } from "../schemas/promptJobArgSchema.ts";
import type { PromptJobCause } from "../schemas/promptJobCauseSchema.ts";
import type {
  AgentHostRef,
  HostJobKeyScope,
  HostJobSummary,
} from "./HostJobs.ts";
import { ProjectSecurityService } from "./ProjectSecurityService.ts";

/**
 * What a feature module asks of an agent job (#Q3988, #Q3989, light since
 * #Q4222): a prompt, the agent and model to run it with, the workspace it
 * runs in, and what the job is about, which pins its key.
 */
export interface AgentJobRequest {
  projectId: number;
  prompt: string;
  /**
   * The Agent host, by slug or id (#Q4223): absent, the project's default
   * one (#Q4636).
   */
  host?: string;
  /**
   * Explicit host-login agent (`antigravity`, `claude`, ...; #E201),
   * mutually exclusive with `agentAccount`.
   */
  agent?: string;
  /**
   * The agent account, by name or id (#Q4636): absent, the project's
   * default one. The account decides the agent CLI the job runs; `model`
   * is that agent's, or absent for its own default.
   */
  agentAccount?: string;
  model?: string;
  /**
   * A prompt's run (#Q4275): the prompt's name, its args as run and what
   * started it, recorded on the job. A run gets a session id of its own,
   * never resumed, so "continue" can come later.
   */
  record?: {
    prompt: string;
    args: PromptJobArg[];
    cause: PromptJobCause;
    /**
     * A hash of the prompt's text as written, before its args and the
     * preamble (#Q4435): a job's usual duration is read from the runs that
     * share it.
     */
    promptHash?: string;
    /**
     * The prompt's title when it ran (#Q5887).
     */
    title?: string;
  };
  /**
   * How many items a run with no args was given (#Q5887), when its prompt
   * counts them: a triage's trusted feedback and the errors open to it.
   */
  covers?: { feedback?: number; errors?: number };
  /**
   * The workspace the job runs in on the host (#Q4218): `q<n>` for a
   * quest's work, unless the caller names one (a triage names `triage`),
   * else `job-<id>`, one of its own (#Q4587).
   */
  workspace?: string;
  /**
   * The code the job asks for (#E173), as a member asked: `read` or `write`
   * is refused when the project has no GitHub repository or the host's Bay
   * predates sources. Absent, {@link defaultSource} applies.
   */
  source?: {
    mode: HostJobSource["mode"];
    ref?: string;
    branch?: string;
    /**
     * A write job continuing an ended one in its kept worktree (#Q4340).
     */
    resume?: boolean;
    /**
     * The workspace's content is always rebuilt (the landing run, #Q5748):
     * Bay may empty a kept worktree it cannot resume instead of refusing.
     */
    disposable?: boolean;
  };
  /**
   * A write run on several quests, or on one it files, works on one branch
   * `b/<job>` (#Q5816) instead of a local scratch branch: its prompt's
   * `branch: "batch"`. Ignored when the request names a branch, an epic or
   * one quest.
   */
  batchBranch?: boolean;
  /**
   * What the job needs when the request names no source: `write` for a
   * quest's build, `read` for everything else. Falls back to `none` on a
   * project with no GitHub repository, where today's runs work from Lore.
   */
  defaultSource?: "read" | "write";
  /**
   * The lane the job runs in on its host (#Q4586, #Q4892): `write` for a job
   * that changes code, `read` for one that does not, `chat` for a persistent
   * chat session. Absent, the source asked for decides.
   */
  lane?: "read" | "write" | "chat";
  /**
   * A bot's turn (#Q4250): the CLI's JSON result, and the
   * conversation it starts or resumes.
   */
  output?: "json";
  session?: { id: string; resume?: boolean };
  /** The job's time, clamped by `AgentJobService.timeoutOf`. */
  timeoutSeconds?: number;
  /**
   * Its idle window (#Q4718): how long the agent may write nothing before
   * Bay pokes it, then kills it. Absent, Bay's default.
   */
  idleSeconds?: number;
  questNumber?: number;
  feedbackNumber?: number;
  /** The global triage's items (#Q4183), instead of `feedbackNumber`. */
  feedbackNumbers?: number[];
  /** An epic review's epic (#Q4214), by number: the key is pinned to it. */
  epicNumber?: number;
  /**
   * One error of the inbox (#Q4471), by id: the key is pinned to it.
   */
  errorId?: number;
  /**
   * A chat session's key scope (#Q4895): room, session, optional project
   * agent, and optional declared tool allowlist (`agent.tools`).
   */
  chatRoomId?: string;
  chatSessionId?: string;
  chatAgentId?: string;
  allowedTools?: string[];
  /**
   * What a prompt's run may start and may not do (#Q6102), on its key.
   */
  pipeline?: HostJobKeyScope["pipeline"];
  rehearsal?: boolean;
  /**
   * The bot that runs the job, by handle (#E240): `job` or another job-mode
   * bot for a prompt's run, the answering bot for a chat turn. Stamped on
   * `host_jobs.bot` and its key's `job_keys.bot`.
   */
  bot?: string;
  startedBy?: string;
  /**
   * The job whose output started this one. Set on its own when a job key
   * makes the request (#Q4222), so the chain guard holds.
   */
  startedByJobId?: string;
  subjectType: string;
  subjectId: string;
  /**
   * A member's own run (#Q4917): Run on a prompt, `agent_run`, a chat
   * turn, Land now. The one job that still starts while the project's
   * jobs are frozen; a job key's request never counts as one.
   */
  byHand?: boolean;
  /**
   * The rules folio whose text the prompt carries (#Q6670), as `#F12`: a
   * final prompt too long for a job is refused naming it.
   */
  rules?: string;
  /** Text from outside the team no member trusted: refused. */
  untrusted?: boolean;
  /**
   * Already-resolved host, agent and account when the caller ran `resolve()`
   * ahead of `start()` (e.g. `PromptRunService.run`, #Q5391).
   */
  resolved?: AgentRunResolved;
  /**
   * Already-resolved project repository (`null` when resolved to none,
   * `undefined` when not yet looked up, #Q5391).
   */
  repository?: string | null;
}

/**
 * What starts an agent job: the runner `@lore/prompts` registers on
 * {@link AgentJobs} (#E175).
 */
export interface AgentJobRunner {
  start(request: AgentJobRequest): Promise<HostJobSummary>;
  /**
   * Runs a registered built-in prompt by its key, with its `prepare`
   * (#Q5101): what core cannot do itself, `PromptRunService` being in
   * `@lore/prompts`. Answers the job started, or the one it waits behind.
   */
  runBuiltin(request: AgentBuiltinRun): Promise<AgentBuiltinStarted>;
  resolve(projectId: number, run: AgentRunPick): Promise<AgentRunResolved>;
  choices(projectId: number): Promise<AgentRunOption[]>;
  writeRules(request: AgentWriteRulesRequest): Promise<string[]>;
}

/**
 * The worktree a chat session that writes is told about (#Q6491).
 */
export interface AgentWriteRulesRequest {
  projectId: number;
  /** The session's local start branch, `scratch/chat-<id>`. */
  branch: string;
}

/**
 * A built-in prompt run the server starts (#Q5101).
 */
export interface AgentBuiltinRun {
  projectId: number;
  /**
   * The built-in's key, e.g. `land` or `work-epic`.
   */
  name: string;
  /**
   * Named arguments for built-ins that declare args (e.g. `fix-pr`'s
   * `pullRequest`, #Q5545).
   */
  args?: Record<string, string>;
  /**
   * Whose run it is: the permissions are theirs.
   */
  startedBy: string;
  /**
   * Caller token when started from an authenticated request, avoiding a
   * redundant user lookup.
   */
  user?: UserAccountToken;
  cause: PromptJobCause;
}

/**
 * What {@link AgentJobRunner.runBuiltin} answers: the job started, or the
 * running one it waits behind as the prompt's one queued run.
 */
export interface AgentBuiltinStarted {
  jobId?: string;
  queuedBehind?: string;
}

/**
 * What a run names (#Q4636, #E201): its host, its explicit host-login agent
 * (`agent`) or its project agent account (`agentAccount`), mutually exclusive.
 */
export interface AgentRunPick {
  host?: string;
  agent?: string;
  agentAccount?: string;
}

/**
 * What a run resolves to (#Q4636, #E201): its host, its agent account (absent
 * on a host-login run or on an older Bay that does not announce accounts), the
 * agent CLI it runs, and whether it explicitly runs on the host's own login.
 *
 * A run that names no host has none (#E274): it waits in the project's
 * shared queue for a machine that fits it, and `models` are those of every
 * Auto and Spare machine that reports its agent.
 */
export interface AgentRunResolved {
  host?: AgentHostRef;
  account?: { id: string; name: string };
  agent: string;
  hostLogin?: boolean;
  /**
   * The models the run may name: its host's for its agent, else those of
   * every machine that could take it, together.
   */
  models?: HostJobToolModel[];
}

/**
 * One host a run may pick, and the agent CLI the project's default account
 * runs there (#Q4223, #Q4636).
 */
export interface AgentRunOption {
  host: string;
  agent?: string;
}

/**
 * The port feature modules start an agent job through (#Q4222), filled by
 * registration since #E175: Plan, Ship and Requirements contribute prompts
 * and read {@link choices}, and a feature package never imports another, so
 * the runner (`@lore/prompts`'s `AgentJobService`) registers here, as
 * Ship's queue registers on `HostJobs`.
 *
 * Unfilled, {@link available} is false, {@link choices} answers `[]` (so
 * every agent entry hides) and {@link start} throws
 * {@link AgentJobsUnavailableError}. The same holds for a project with the
 * `prompts` capability off (#Q4314): only the asking project's switch
 * decides, never the host's, which may be lent to it.
 */
export class AgentJobs {
  /**
   * Where a prompt wants the run's preamble (#Q4224): replaced when the job
   * starts, once its source is known. Part of the contract, since Plan's
   * prompts place it.
   */
  public static readonly PREAMBLE_MARKER = "<<<LORE_AGENT_RUN_PREAMBLE>>>";

  protected readonly security = $inject(ProjectSecurityService);
  protected runner?: AgentJobRunner;

  public register(runner: AgentJobRunner): void {
    if (this.runner) {
      throw new AlephaError("An agent job runner is already registered");
    }
    this.runner = runner;
  }

  public get available(): boolean {
    return this.runner !== undefined;
  }

  /**
   * Runs a registered built-in by its key (#Q5101), refused as
   * {@link start} is with no Agent host or Prompts off.
   */
  public async runBuiltin(
    request: AgentBuiltinRun,
  ): Promise<AgentBuiltinStarted> {
    return (await this.need(request.projectId)).runBuiltin(request);
  }

  public async start(request: AgentJobRequest): Promise<HostJobSummary> {
    // Chat-lane jobs run without requiring the `prompts` capability (#Q4891).
    return (await this.need(request.projectId, request.lane === "chat")).start(
      request,
    );
  }

  /**
   * What a chat session that writes is told of its worktree, its branches,
   * its temp folder and the browser (#Q6491): the write rules of an agent
   * run's preamble, which is `@lore/prompts`'s, one Markdown item each.
   */
  public async writeRules(request: AgentWriteRulesRequest): Promise<string[]> {
    return (await this.need(request.projectId, true)).writeRules(request);
  }

  /**
   * The host and agent a run would use, or the refusal that says which to
   * name (#Q4223). Pass `{ forChat: true }` to resolve without `prompts`.
   */
  public async resolve(
    projectId: number,
    run: AgentRunPick,
    options?: { forChat?: boolean },
  ): Promise<AgentRunResolved> {
    return (await this.need(projectId, options?.forChat)).resolve(
      projectId,
      run,
    );
  }

  /**
   * The hosts and agents a run of this project may pick from (#Q4223):
   * none without a runner, or with Prompts off (unless `forChat` is set).
   */
  public async choices(
    projectId: number,
    options?: { forChat?: boolean },
  ): Promise<AgentRunOption[]> {
    if (!this.runner || (!options?.forChat && !(await this.isOn(projectId)))) {
      return [];
    }
    return this.runner.choices(projectId);
  }

  /**
   * Whether the project has the `prompts` capability on (#Q4314).
   */
  public async isOn(projectId: number): Promise<boolean> {
    return this.security.hasCapability(
      await this.security.capabilitiesOf(projectId),
      "prompts",
    );
  }

  protected async need(
    projectId: number,
    allowWithoutPrompts = false,
  ): Promise<AgentJobRunner> {
    if (
      !this.runner ||
      (!allowWithoutPrompts && !(await this.isOn(projectId)))
    ) {
      throw new AgentJobsUnavailableError();
    }
    return this.runner;
  }
}
