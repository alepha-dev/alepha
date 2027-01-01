import { AlephaError } from "alepha";

import type { MachineJobCiStep } from "../../machine/schemas/machineFrameSchemas.ts";
import type { HostJob } from "../entities/hostJobs.ts";
import type { AgentJobStepsValue } from "../schemas/agentJobStepsSchema.ts";
import type {
  HostJobToolModel,
  HostJobToolQuota,
} from "../schemas/hostInventoryJobsSchema.ts";
import type { HostJobSource } from "../schemas/hostJobInputSchema.ts";
import type { HostJobTotals } from "../schemas/hostJobTotalsSchema.ts";
import type { HostJobKind, HostJobStatus } from "../schemas/hostJobValues.ts";
import type { MachineNewRuns } from "../schemas/machineNewRunsSchema.ts";
import type { PromptJobArg } from "../schemas/promptJobArgSchema.ts";
import type { PromptJobCause } from "../schemas/promptJobCauseSchema.ts";

declare module "alepha" {
  interface Hooks {
    /**
     * A host job reached a terminal status (#Q3984): succeeded, failed,
     * cancelled or timed out. Emitted by the queue; core revokes the job's
     * key, and a check's end sets its Agent host's state.
     */
    "host:job:ended": {
      job: HostJobSummary;
      /**
       * What the run cost, as Bay sent it (#Q5135): absent from an older
       * Bay, a run with no final line, and every job ended without an
       * outcome (a cancel, the sweep).
       */
      totals?: HostJobTotals;
      /**
       * The steps it ended with: the quests it accepted, each with its
       * accept-to-complete window.
       */
      steps?: AgentJobStepsValue;
      /**
       * Per-step outcomes for a `kind: "ci"` job (#Q5505).
       */
      ciSteps?: MachineJobCiStep[];
      /**
       * The job was cancelled before any machine ran it (#Q6703): it has no
       * log, accepted no quest and asked nothing, so a listener has none of
       * them to look for.
       */
      neverStarted?: true;
    };
    /**
     * A machine refused a job with `step: "busy"` (#Q5507): listeners such as
     * Lore CI's pool scheduler may release the job so another free machine can
     * claim it.
     */
    "host:job:busy": {
      job: HostJobSummary;
    };
    /**
     * A member moved a job to another machine (#Q6538), `job.machineId` the
     * new one: a listener that keeps the job's machine on a row of its own
     * follows it. Emitted before the new machine is offered the job.
     */
    "host:job:moved": {
      job: HostJobSummary;
    };
    /**
     * A member unfroze a project's jobs (#Q6858): what could not start on its
     * own meanwhile may look again. Not emitted for jobs that were not frozen.
     */
    "host:jobs:unfrozen": {
      projectId: number;
    };
    /**
     * A machine completed its WebSocket `hello` handshake and resumed its
     * queue (#Q5505): listeners (such as Lore CI's scheduler) may dispatch
     * pending work onto it.
     */
    "machine:hello": {
      machineId: string;
    };
    /**
     * A machine persisted an `inventory` frame carrying its capabilities and
     * runner pool (#Q5628): listeners (such as Lore CI's scheduler) may
     * immediately dispatch queued work without waiting for the sweep cron.
     */
    "machine:inventory": {
      machineId: string;
    };
    /**
     * A new log chunk was stored for a running host job (#Q4893): chat
     * sessions consume stdout past their saved offset to stream and finalize
     * turns while the job stays live.
     */
    "host:job:log": {
      jobId: string;
      stream: "stdout" | "stderr";
      offset: number;
      chunk: string;
    };
  }
}

/**
 * What a module asks a host to run.
 *
 * `input` is the job's structured spec without its credential: the agent and
 * its model, the workspace, the rendered prompt and the timeout. The credential a job holds is minted
 * when the machine pulls the spec, through {@link HostJobKeyIssuer}, so no
 * row ever stores it.
 */
export interface HostJobRequest {
  /**
   * The job's id, when the caller needs it before the row exists: a write
   * job's branch `lore/job-<id>` is named from it (#Q4248).
   */
  id?: string;
  projectId: number;
  /**
   * The machine that runs it (#Q4968). Absent, the job waits in its
   * project's shared queue (#E274) for the first fitting Auto machine with
   * a free slot, else a Spare one.
   */
  machineId?: string;
  kind: HostJobKind;
  input: HostJobInput;
  /** The member who started it; their rank bounds the job's key. */
  startedBy?: string;
  /** The job whose output started this one, for the chain guard. */
  startedByJobId?: string;
  /**
   * The running `write`-lane parent job whose slot this child job inherits on
   * the same machine (#Q5505).
   */
  parentJobId?: string;
  /**
   * A member's own run (#Q4917): the one job that still starts while the
   * project's jobs are frozen. Never a trigger, a follow-up or a chain.
   */
  byHand?: boolean;
  /** What the job is about, for its page and its list: a feedback, a quest. */
  subjectType?: string;
  subjectId?: string;
  /** The prompt a run ran, its args and its cause (#Q4275). */
  prompt?: string;
  args?: PromptJobArg[];
  cause?: PromptJobCause;
  /**
   * A hash of the prompt's text as written (#Q4435): a job's usual duration
   * is read from the runs that share it.
   */
  promptHash?: string;
  /**
   * The bot that runs it, by handle (#E240): stamped on `host_jobs.bot` and
   * on its key's `job_keys.bot`.
   */
  bot?: string;
}

/**
 * The spec a job carries, Lore's half of Bay's `jobSpec` (#Q4222): the
 * agent and its model, the workspace, the prompt and the timeout. Bay
 * validates every field again and builds the command line from its adapter
 * for the agent.
 */
export interface HostJobInput {
  /**
   * The agent CLI the job runs, by the name of Bay's adapter (`claude`,
   * #Q4219), and the model passed to it; no model leaves the
   * CLI's own default.
   */
  agent?: string;
  /**
   * True when the job explicitly chose the host's own sign-in for its agent
   * (`<Agent> (host)` / `--agent <id>`, #E201). Lore's record only.
   */
  hostLogin?: boolean;
  model?: string;
  /**
   * The agent account the job signs its agent in with (#Q4636), by id and
   * name: never its secret, which only the spec a host pulls carries.
   */
  agentAccount?: { id: string; name: string };
  /**
   * The workspace an agent job runs in on the host (#Q4218), a short key
   * such as `triage` or `q12`: Bay runs it in
   * `<jobs base>/<project slug>/<workspace>`, kept between runs.
   */
  workspace?: string;
  prompt?: string;
  /**
   * The code the job finds when it starts (#E173): none, a read-only
   * checkout, or a worktree to change. Absent is `none`.
   */
  source?: HostJobSource;
  /**
   * The lane it runs in (#Q4586, #Q4892): `write` for a job that changes
   * code, `read` for one that does not, `chat` for a persistent chat session.
   * Absent, the source decides.
   */
  lane?: "read" | "write" | "chat";
  /**
   * `json` for a job whose answer is read when it ends (#Q4250): the CLI
   * prints one JSON result instead of its stream.
   */
  output?: "json";
  /**
   * The conversation the run starts, or resumes (#Q4250).
   */
  session?: { id: string; resume?: boolean };
  timeoutSeconds: number;
  /**
   * Its idle window (#Q4718): how long the agent may write nothing before
   * Bay pokes it, then kills it. Absent, Bay's default.
   */
  idleSeconds?: number;
  /**
   * What the job's key is pinned to, minted at pull time. Absent for a job
   * that holds no key (a check).
   */
  key?: HostJobKeyScope;
}

/**
 * The pins of a job key (#Q3995): one project always, and optionally one
 * quest, a set of feedback items, one epic or one error. The key reaches Lore's MCP
 * only, and any tool its owner's rank allows within those pins (#Q4222).
 */
export interface HostJobKeyScope {
  questId?: number;
  feedbackId?: number;
  /**
   * A set of feedback items instead of one (#Q4183): the global triage
   * reaches the pending items it was given, and no other.
   */
  feedbackIds?: number[];
  /**
   * An epic review's epic (#Q4214), by number: `epic_*` tools reach it only,
   * creates file under it, quest writes touch its quests only.
   */
  epicId?: number;
  /**
   * One error of the inbox (#Q4471), by id: the error tools that name one
   * reach it only.
   */
  errorId?: number;
  /**
   * A chat session's scope (#Q4895): room, session, optional project agent,
   * and optional declared tool allowlist (`agent.tools`).
   */
  chatRoomId?: string;
  chatSessionId?: string;
  chatAgentId?: string;
  allowedTools?: string[];
  /**
   * The CI pipeline a prompt's run may start (#Q6102): its slug, the run's
   * args, which fill the pipeline's inputs of the same name, and the args
   * whose option needing a confirmation the run did not take.
   */
  pipeline?: {
    slug: string;
    inputs: Record<string, string>;
    unconfirmed: string[];
  };
  /**
   * A run of a prompt with an option needing a confirmation that took none
   * (#Q6102), a dry run: its keys read, file and start its pipeline, and
   * publish nothing.
   */
  rehearsal?: boolean;
}

export interface HostJobSummary {
  id: string;
  projectId: number;
  machineId?: string;
  /**
   * Started with no machine (#E274): it waits in its project's shared
   * queue while `machineId` is absent, and returns there when the machine
   * that took it answers busy or goes offline before picking it up.
   */
  shared?: boolean;
  /**
   * Answered by a start only (#E274): the slug of the machine that has the
   * job, or why it still waits for one.
   */
  machine?: string;
  waits?: string;
  kind: HostJobKind;
  status: HostJobStatus;
  startedBy?: string;
  startedByJobId?: string;
  parentJobId?: string;
  subjectType?: string;
  subjectId?: string;
  reason?: string;
  exitCode?: number;
  /** The commit its source resolved, from the host's terminal ack. */
  commit?: string;
  /** A kept worktree's sentence, from the host's terminal ack. */
  warning?: string;
  queuedAt: string;
  startedAt?: string;
  endedAt?: string;
  input: HostJobInput;
  /** The prompt a run ran, its args, its cause and its reply (#Q4275). */
  prompt?: string;
  /**
   * The bot that ran it, by handle (#E240).
   */
  bot?: string;
  args?: PromptJobArg[];
  cause?: PromptJobCause;
  result?: string;
  resultTruncated?: boolean;
}

/**
 * What mints a job's credential when the machine pulls its spec: the job
 * key of #Q3995, registered by core's key service. Answers the key's
 * plaintext once; the row holds its hash.
 */
export interface HostJobKeyIssuer {
  mint(job: HostJobSummary, scope: HostJobKeyScope): Promise<string>;
  revoke(jobId: string): Promise<void>;
}

/**
 * The implementation Ship registers: the `host_jobs` queue.
 */
export interface HostJobQueue {
  start(request: HostJobRequest): Promise<HostJobSummary>;
  get(jobId: string): Promise<HostJobSummary | undefined>;
  /**
   * One stream of a job's log, whole (#Q4250): what a bot's answer
   * is read from once its job ended. Nothing else reads an agent's output.
   */
  text(jobId: string, stream: "stdout" | "stderr"): Promise<string>;
  /**
   * Reads assembled job log bytes past the given offsets (#Q4893).
   */
  readLog(
    jobId: string,
    after?: { stdout?: number; stderr?: number },
  ): Promise<{
    stdout: string;
    stderr: string;
    next: { stdout: number; stderr: number };
  }>;
  /**
   * Sends a turn message to a running `chat`-lane job via `job-message`,
   * returning the enqueued command id for async failure handling (#Q4893).
   */
  sendMessage(jobId: string, message: string, by?: string): Promise<string>;
  /** The project's job on a subject that is still queued or running. */
  active(
    projectId: number,
    subjectType: string,
    subjectId: string,
  ): Promise<HostJobSummary | undefined>;
  /**
   * The project's newest jobs on a subject, whatever their status (#Q4471):
   * what an error's thread reads to show the runs that have not answered.
   * `limit` reads fewer: a row holds its whole prompt and reply.
   */
  ofSubject(
    projectId: number,
    subjectType: string,
    subjectId: string,
    limit?: number,
  ): Promise<HostJobSummary[]>;
  cancel(jobId: string, by?: string): Promise<HostJobSummary>;
  /** Whether the chain behind a job already holds a job of this kind. */
  chainHolds(jobId: string, kind: HostJobKind): Promise<boolean>;
  /**
   * Asks the hosts that ran the project's agent jobs to delete a workspace,
   * or all of them (#Q4218). Answers how many hosts were asked.
   */
  removeWorkspaces(projectId: number, workspace?: string): Promise<number>;
  /**
   * Offers a machine the jobs it held back (#Q6816), those its Bay answered
   * busy for included.
   */
  resume(machineId: string): Promise<void>;
}

/**
 * A project's Agent host as an agent kind sees it.
 */
export interface AgentHostRef {
  id: string;
  slug: string;
  status?: string;
  /** Past its grace period without reporting (#Q3733): `host.offline`. */
  offline?: boolean;
  /**
   * Bay version reported by the machine's `hello` handshake (#Q5679): used
   * to guard features like `kind: "ci"` jobs introduced in Bay `1.3.0`.
   */
  bayVersion?: string;
  /**
   * Target Bay version of a deferred upgrade draining write jobs (#Q5687):
   * schedulers must not dispatch new jobs while this is set.
   */
  pendingUpgradeVersion?: string;
  /**
   * True while an open `upgrade` or `bay-restart` command is queued or
   * running on the machine (#Q5687): schedulers must not claim new jobs onto
   * it until Bay acks the command.
   */
  stopping?: boolean;
  /**
   * The agent CLIs the host's inventory reports as answering (#Q4220), by
   * adapter name. Undefined when it reported none yet.
   */
  agents?: string[];
  /**
   * Registered agents the host reports installed, healthy, and explicitly
   * signed in on the host (`signedIn === true`, #E201): used by UI pickers
   * and zero-account project fallback.
   */
  hostAgents?: string[];
  /**
   * Registered agents the host reports installed and explicitly signed out
   * (`signedIn === false`, #E201): refused before dispatch, while unknown
   * (`signedIn === undefined`) still reaches Bay's fresh probe.
   */
  signedOutAgents?: string[];
  /**
   * Optional per-agent quota buckets reported by the host (#E201).
   */
  hostAgentQuotas?: Record<string, HostJobToolQuota[]>;
  /**
   * Optional per-agent live model lists reported by the host (#E201).
   */
  hostAgentModels?: Record<string, HostJobToolModel[]>;
  /**
   * When the host came to the project: created there, or lent to it. The
   * oldest is the default when none was set (#Q4636).
   */
  addedAt?: string;
  /**
   * Lent by the project it belongs to. Its slug may be one of the borrower's
   * own machines too, and a slug names the own one first (#Q6725).
   */
  lent?: boolean;
  /**
   * The host's Bay signs a job's agent in with the account its spec carries
   * (#Q4639): a job with no agent account is refused there.
   */
  agentAccounts?: boolean;
  /**
   * The host's chat lane width (`--max-chat-jobs`, #Q4892): absent on an
   * older Bay that has no chat lane yet.
   */
  maxChatJobs?: number;
  /**
   * Agent CLIs the host reports as found, healthy, and supporting stdin
   * messages (`tool.messages === true`, #Q4891). Undefined when the host
   * reported no tools yet.
   */
  messageAgents?: string[];
  /**
   * The host's New runs value in the project asked about (#E274): `auto`
   * takes any run that names no machine, `spare` the same when no fitting
   * `auto` host has a free slot, `named` only the runs that name it.
   */
  newRuns?: MachineNewRuns;
}

/**
 * What core's Agent host service registers (#Q3985): the Agent hosts a
 * project may run its agent jobs on, its own and those lent to it. A run
 * that names none takes the project's default (#Q4636).
 */
export interface AgentHostListOptions {
  /**
   * When false, skips the `machine_commands` lookup used to populate
   * `stopping` (#Q5687) for callers whose dispatch path checks stopping itself.
   */
  includeStopping?: boolean;
}

export interface AgentHostDirectory {
  /**
   * Each project's Agent hosts, in a number of queries that does not follow
   * the number of projects. A project with none may be absent.
   */
  listMany(
    projectIds: number[],
    options?: AgentHostListOptions,
  ): Promise<Map<number, AgentHostRef[]>>;
}

/**
 * Job fields inspected by {@link HostJobVisibilityGuard} (#Q4893).
 */
export interface HostJobVisibilityRef {
  id: string;
  projectId: number;
  kind: HostJobKind;
  input: HostJobInput;
  startedBy?: string | null;
  subjectType?: string | null;
  subjectId?: string | null;
}

/**
 * Decides whether a `machine:read` viewer may see a restricted job (such as a
 * private or personal chat session job, #Q4893).
 */
export interface HostJobVisibilityGuard {
  canRead(job: HostJobVisibilityRef, userId: string): Promise<boolean>;
  /**
   * Whether a viewer who may read the job may also read its raw log: what
   * the agent and its tools wrote, credentials included. Optional; the log
   * follows the job when omitted.
   */
  canReadLog?(job: HostJobVisibilityRef, userId: string): Promise<boolean>;
  /**
   * Batched visibility check for a list of jobs (#Q5493): returns the subset
   * of `job.id` values `userId` may read. Optional; `HostJobs.canReadJobs`
   * falls back to `canRead` when omitted.
   */
  canReadMany?(
    jobs: HostJobVisibilityRef[],
    userId: string,
  ): Promise<Set<string>>;
  /**
   * Batched recipient check for a single job (#Q5493): returns the subset of
   * `userIds` allowed to read `job`. Optional; `HostJobs.canReadJobForUsers`
   * falls back to `canRead` when omitted.
   */
  canReadForUsers?(
    job: HostJobVisibilityRef,
    userIds: string[],
  ): Promise<Set<string>>;
}

/**
 * Builds the execution spec Bay pulls for a non-agent job kind (such as
 * `kind: "ci"`, #Q5505) at `machineJob` pull time so plaintext secrets and
 * ephemeral tokens are never stored in `host_jobs.input`.
 */
export type HostJobSpecBuilder = (
  job: HostJobSummary,
  origin: string,
) => Promise<Record<string, unknown>>;

/**
 * Why a machine reporting `version` cannot run a job of a non-agent kind
 * (#Q6538), or nothing: read before the job moves there, and as it starts.
 */
export type HostJobMachineRefusal = (machine: {
  version?: string | null;
  slug?: string;
  label?: string | null;
}) => string | undefined;

/**
 * What holds a machine's write lane (#Q6816): an exclusive CI job that runs
 * there, or is ready and waits for it. No other top-level write job starts on
 * that machine meanwhile, whatever its project.
 */
export interface HostJobWriteHold {
  /**
   * The subject of the host job the lane is kept for: the one job the hold
   * lets through.
   */
  subjectId: string;
  /**
   * Who holds it, as a person reads it: `job "measure" of Acme`.
   */
  label: string;
  running: boolean;
}

/**
 * The hold of each of these machines; one that is free is absent. Read each
 * time, never stored: a hold somebody had to clear would outlive a cancel or
 * a crash.
 */
export type HostJobWriteHoldReader = (
  machineIds: string[],
) => Promise<Map<string, HostJobWriteHold>>;

/**
 * What a {@link HostJobPromptRefresher} reads of the job.
 */
export type HostJobToRefresh = Pick<HostJob, "id" | "projectId" | "input">;

/**
 * Brings up to date what a prompt says of the project, for a job that can
 * wait long for its machine: the prompt was rendered when it was queued.
 * Answers the whole prompt, or nothing to leave it.
 */
export type HostJobPromptRefresher = (
  job: HostJobToRefresh,
) => Promise<string | undefined>;

/**
 * The port other modules start a job through (#Q3984): the queue
 * (`HostJobService`) runs each job on a machine (#Q4968) and registers here,
 * so the agent kind (core's `AgentJobService`) reaches it through this
 * class. With no queue registered, starting a job throws.
 *
 * The key issuer is core's own (#Q3995), registered beside it.
 */
export class HostJobs {
  /**
   * What a viewer refused a job's raw log reads ({@link canReadJobLog}).
   */
  public static readonly LOG_REFUSED =
    "This log holds a credential a bot was answered in its room: it is not shown. The room shows the turn, the credential hidden.";

  protected queue?: HostJobQueue;
  protected issuer?: HostJobKeyIssuer;
  protected agents?: AgentHostDirectory;
  protected visibilityGuards: HostJobVisibilityGuard[] = [];
  protected readonly specBuilders = new Map<HostJobKind, HostJobSpecBuilder>();
  protected readonly machineRefusals = new Map<
    HostJobKind,
    HostJobMachineRefusal
  >();
  protected readonly promptRefreshers: HostJobPromptRefresher[] = [];
  protected writeHoldReader?: HostJobWriteHoldReader;

  /**
   * Registers what says which machines' write lanes are held (#Q6816).
   */
  public registerWriteHolds(reader: HostJobWriteHoldReader): void {
    if (this.writeHoldReader) {
      throw new AlephaError("A write lane hold reader is already registered");
    }
    this.writeHoldReader = reader;
  }

  /**
   * The holds of these machines' write lanes, read now (#Q6816). Empty
   * without a module that holds any.
   */
  public async writeHolds(
    machineIds: string[],
  ): Promise<Map<string, HostJobWriteHold>> {
    if (machineIds.length === 0) return new Map();
    return (await this.writeHoldReader?.(machineIds)) ?? new Map();
  }

  /**
   * What a write job held back by a hold says it waits for.
   */
  public static heldReason(slug: string, hold: HostJobWriteHold): string {
    return `Machine "${slug}" is kept for the exclusive ${hold.label}, which ${hold.running ? "runs there" : "waits for it"}`;
  }

  /**
   * Registers what brings a job's prompt up to date as it starts (#Q6234).
   */
  public registerPromptRefresher(refresher: HostJobPromptRefresher): void {
    this.promptRefreshers.push(refresher);
  }

  /**
   * The prompt a job starts with, or nothing when its queued one still
   * holds (#Q6234).
   */
  public async refreshPrompt(
    job: HostJobToRefresh,
  ): Promise<string | undefined> {
    let prompt: string | undefined;
    for (const refresher of this.promptRefreshers) {
      prompt =
        (await refresher(
          prompt === undefined
            ? job
            : { ...job, input: { ...job.input, prompt } },
        )) ?? prompt;
    }
    return prompt === job.input.prompt ? undefined : prompt;
  }

  /**
   * Registers a pull-time spec builder for `kind` (#Q5505).
   */
  public registerSpecBuilder(
    kind: HostJobKind,
    builder: HostJobSpecBuilder,
  ): void {
    this.specBuilders.set(kind, builder);
  }

  /**
   * Returns the pull-time spec builder registered for `kind`, if any (#Q5505).
   */
  public specBuilder(kind: HostJobKind): HostJobSpecBuilder | undefined {
    return this.specBuilders.get(kind);
  }

  /**
   * Registers which machines cannot run a job of `kind` (#Q6538).
   */
  public registerMachineRefusal(
    kind: HostJobKind,
    refusal: HostJobMachineRefusal,
  ): void {
    this.machineRefusals.set(kind, refusal);
  }

  /**
   * Why this machine cannot run a job of `kind`, or nothing (#Q6538).
   */
  public machineRefusal(
    kind: HostJobKind,
    machine: Parameters<HostJobMachineRefusal>[0],
  ): string | undefined {
    return this.machineRefusals.get(kind)?.(machine);
  }

  public registerAgentHosts(agents: AgentHostDirectory): void {
    if (this.agents) {
      throw new AlephaError("An Agent host directory is already registered");
    }
    this.agents = agents;
  }

  /**
   * The Agent hosts a project may run its agent jobs on, each with the
   * agent CLIs it reports (#Q4223). Empty without one: the agent entries
   * hide, and an agent job refuses to start.
   */
  public async agentHosts(
    projectId: number,
    options?: AgentHostListOptions,
  ): Promise<AgentHostRef[]> {
    const hosts = await this.agentHostsOfMany([projectId], options);
    return hosts.get(projectId) ?? [];
  }

  /**
   * {@link agentHosts} of several projects at once, in as many queries as for
   * one (#Q6748). A project with none may be absent.
   */
  public async agentHostsOfMany(
    projectIds: number[],
    options?: AgentHostListOptions,
  ): Promise<Map<number, AgentHostRef[]>> {
    return (await this.agents?.listMany(projectIds, options)) ?? new Map();
  }

  /**
   * Asks the hosts that ran a workspace's jobs to delete it (#Q4218): a
   * quest's build directory once the quest is done. Nothing without Ship.
   */
  public async removeWorkspaces(
    projectId: number,
    workspace?: string,
  ): Promise<number> {
    return (await this.queue?.removeWorkspaces(projectId, workspace)) ?? 0;
  }

  public registerQueue(queue: HostJobQueue): void {
    if (this.queue) {
      throw new AlephaError("A host job queue is already registered");
    }
    this.queue = queue;
  }

  public registerKeyIssuer(issuer: HostJobKeyIssuer): void {
    if (this.issuer) {
      throw new AlephaError("A host job key issuer is already registered");
    }
    this.issuer = issuer;
  }

  public get available(): boolean {
    return this.queue !== undefined;
  }

  public async start(request: HostJobRequest): Promise<HostJobSummary> {
    return this.need().start(request);
  }

  /**
   * Registers a visibility guard restricting which `machine:read` viewers may see
   * sensitive jobs such as private/personal chat sessions (#Q4893).
   */
  public registerVisibilityGuard(guard: HostJobVisibilityGuard): void {
    this.visibilityGuards.push(guard);
  }

  /**
   * Returns whether `userId` may read `job` (#Q4893). Non-chat jobs are open
   * to any `machine:read` member unless a guard denies them; `chat`-lane jobs
   * fail closed for everyone except `startedBy` unless a registered guard
   * grants room access.
   */
  public async canReadJob(
    job: HostJobVisibilityRef,
    userId: string | undefined,
  ): Promise<boolean> {
    const isChat = job.kind === "agent" && job.input.lane === "chat";
    if (!isChat) {
      if (!userId || this.visibilityGuards.length === 0) return true;
      for (const guard of this.visibilityGuards) {
        if (!(await guard.canRead(job, userId))) return false;
      }
      return true;
    }
    if (!userId) return false;
    if (this.visibilityGuards.length === 0) {
      return Boolean(job.startedBy && job.startedBy === userId);
    }
    for (const guard of this.visibilityGuards) {
      if (!(await guard.canRead(job, userId))) return false;
    }
    return true;
  }

  /**
   * Whether a viewer {@link canReadJob} lets in may also read the chat job's raw
   * log; any other job's log follows the job.
   */
  public async canReadJobLog(
    job: HostJobVisibilityRef,
    userId: string | undefined,
  ): Promise<boolean> {
    if (job.kind !== "agent" || job.input.lane !== "chat") return true;
    if (!userId) return false;
    for (const guard of this.visibilityGuards) {
      if (guard.canReadLog && !(await guard.canReadLog(job, userId))) {
        return false;
      }
    }
    return true;
  }

  /**
   * Batched visibility check for a list of jobs (#Q5493), returning the set
   * of `job.id` values `userId` may read. Preserves `canReadJob`'s fail-closed
   * semantics for `chat`-lane jobs and falls back to `guard.canRead` for any
   * guard that does not implement `canReadMany`.
   */
  public async canReadJobs(
    jobs: HostJobVisibilityRef[],
    userId: string | undefined,
  ): Promise<Set<string>> {
    const allowed = new Set<string>();
    if (jobs.length === 0) return allowed;
    const isChat = (job: HostJobVisibilityRef) =>
      job.kind === "agent" && job.input.lane === "chat";

    if (!userId) {
      for (const job of jobs) {
        if (!isChat(job)) allowed.add(job.id);
      }
      return allowed;
    }
    if (this.visibilityGuards.length === 0) {
      for (const job of jobs) {
        if (!isChat(job) || (job.startedBy && job.startedBy === userId)) {
          allowed.add(job.id);
        }
      }
      return allowed;
    }

    let remaining = jobs;
    for (const guard of this.visibilityGuards) {
      if (remaining.length === 0) break;
      if (guard.canReadMany) {
        const kept = await guard.canReadMany(remaining, userId);
        remaining = remaining.filter((job) => kept.has(job.id));
      } else {
        const next: HostJobVisibilityRef[] = [];
        for (const job of remaining) {
          if (await guard.canRead(job, userId)) next.push(job);
        }
        remaining = next;
      }
    }
    for (const job of remaining) allowed.add(job.id);
    return allowed;
  }

  /**
   * Batched recipient check for a single job (#Q5493), returning the subset
   * of `userIds` that may read `job`. Used by `job.changed` fan-out so
   * multi-member projects do not re-query chat room visibility per recipient.
   */
  public async canReadJobForUsers(
    job: HostJobVisibilityRef,
    userIds: Iterable<string>,
  ): Promise<Set<string>> {
    const distinct = [...new Set(userIds)];
    if (distinct.length === 0) return new Set();
    const isChat = job.kind === "agent" && job.input.lane === "chat";
    if (this.visibilityGuards.length === 0) {
      return isChat
        ? new Set(
            distinct.filter((id) =>
              Boolean(job.startedBy && job.startedBy === id),
            ),
          )
        : new Set(distinct);
    }

    let remaining = distinct;
    for (const guard of this.visibilityGuards) {
      if (remaining.length === 0) break;
      if (guard.canReadForUsers) {
        const kept = await guard.canReadForUsers(job, remaining);
        remaining = remaining.filter((id) => kept.has(id));
      } else {
        const next: string[] = [];
        for (const id of remaining) {
          if (await guard.canRead(job, id)) next.push(id);
        }
        remaining = next;
      }
    }
    return new Set(remaining);
  }

  /**
   * One stream of a job's log, whole: empty without Ship.
   */
  public async text(
    jobId: string,
    stream: "stdout" | "stderr",
  ): Promise<string> {
    return (await this.queue?.text(jobId, stream)) ?? "";
  }

  /**
   * Reads assembled log chunks past the given byte offsets (#Q4893).
   */
  public async readLog(
    jobId: string,
    after?: { stdout?: number; stderr?: number },
  ): Promise<{
    stdout: string;
    stderr: string;
    next: { stdout: number; stderr: number };
  }> {
    return (
      (await this.queue?.readLog(jobId, after)) ?? {
        stdout: "",
        stderr: "",
        next: { stdout: after?.stdout ?? 0, stderr: after?.stderr ?? 0 },
      }
    );
  }

  /**
   * Sends a turn message to a running `chat`-lane job, returning the
   * `job-message` command id (#Q4893).
   */
  public async sendMessage(
    jobId: string,
    message: string,
    by?: string,
  ): Promise<string> {
    return this.need().sendMessage(jobId, message, by);
  }

  public async get(jobId: string): Promise<HostJobSummary | undefined> {
    return this.queue?.get(jobId);
  }

  public async active(
    projectId: number,
    subjectType: string,
    subjectId: string,
  ): Promise<HostJobSummary | undefined> {
    return this.queue?.active(projectId, subjectType, subjectId);
  }

  public async ofSubject(
    projectId: number,
    subjectType: string,
    subjectId: string,
    limit?: number,
  ): Promise<HostJobSummary[]> {
    return (
      (await this.queue?.ofSubject(projectId, subjectType, subjectId, limit)) ??
      []
    );
  }

  public async cancel(jobId: string, by?: string): Promise<HostJobSummary> {
    return this.need().cancel(jobId, by);
  }

  /**
   * Offers a machine the jobs it held back, once its write lane is no longer
   * held (#Q6816).
   */
  public async resume(machineId: string): Promise<void> {
    await this.queue?.resume(machineId);
  }

  public async chainHolds(jobId: string, kind: HostJobKind): Promise<boolean> {
    return (await this.queue?.chainHolds(jobId, kind)) ?? false;
  }

  /**
   * Mints the job's key, or answers undefined when no issuer is registered:
   * the spec then carries no key, and Bay refuses an agent job without one.
   */
  public async mintKey(
    job: HostJobSummary,
    scope: HostJobKeyScope,
  ): Promise<string | undefined> {
    return this.issuer?.mint(job, scope);
  }

  public async revokeKey(jobId: string): Promise<void> {
    await this.issuer?.revoke(jobId);
  }

  protected need(): HostJobQueue {
    if (!this.queue) {
      throw new AlephaError(
        "No host job queue is registered: Ship runs host jobs",
      );
    }
    return this.queue;
  }
}
