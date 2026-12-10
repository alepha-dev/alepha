import { AlephaError } from "alepha";

import type { Host } from "../entities/hosts.ts";
import { AgentJobsUnavailableError } from "../errors/AgentJobsUnavailableError.ts";
import type {
  HostJobToolModel,
  HostJobToolQuota,
} from "../schemas/hostInventoryJobsSchema.ts";
import type { HostJobSource } from "../schemas/hostJobInputSchema.ts";
import type { HostJobKind, HostJobStatus } from "../schemas/hostJobValues.ts";
import type { PromptJobArg } from "../schemas/promptJobArgSchema.ts";
import type { PromptJobCause } from "../schemas/promptJobCauseSchema.ts";

declare module "alepha" {
  interface Hooks {
    /**
     * A host job reached a terminal status (#Q3984): succeeded, failed,
     * cancelled or timed out. Emitted by the queue; core revokes the job's
     * key, and a check's end sets its Agent host's state.
     */
    "host:job:ended": { job: HostJobSummary };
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
  hostId: string;
  kind: HostJobKind;
  input: HostJobInput;
  /** The member who started it; their rank bounds the job's key. */
  startedBy?: string;
  /** The job whose output started this one, for the chain guard. */
  startedByJobId?: string;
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
}

export interface HostJobSummary {
  id: string;
  projectId: number;
  hostId?: string;
  kind: HostJobKind;
  status: HostJobStatus;
  startedBy?: string;
  startedByJobId?: string;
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
   * One stream of a job's log, whole (#Q4250): what a chat agent's answer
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
   */
  ofSubject(
    projectId: number,
    subjectType: string,
    subjectId: string,
  ): Promise<HostJobSummary[]>;
  cancel(jobId: string, by?: string): Promise<HostJobSummary>;
  /** Whether the chain behind a job already holds a job of this kind. */
  chainHolds(jobId: string, kind: HostJobKind): Promise<boolean>;
  /**
   * Asks the hosts that ran the project's agent jobs to delete a workspace,
   * or all of them (#Q4218). Answers how many hosts were asked.
   */
  removeWorkspaces(projectId: number, workspace?: string): Promise<number>;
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
   * The host's Bay signs a job's agent in with the account its spec carries
   * (#Q4639): a job with no agent account is refused there.
   */
  agentAccounts?: boolean;
  /**
   * The host's Bay clones any git remote with its jobs user's credentials
   * (#Q4644): a job of a project whose repository is not on GitHub runs only
   * there.
   */
  gitRemotes?: boolean;
  /**
   * The host's Bay prepares a job's source (#E173). A read or write job is
   * refused on a host that does not say so.
   */
  sources?: boolean;
  /**
   * The jobs user, and whether its `gh` says it is signed out (#Q4256): a
   * read or write job is refused before it is queued then.
   */
  jobsUser?: string;
  ghSignedOut?: boolean;
  /**
   * The host's Bay runs a job with the GitHub token its spec carries
   * (#Q4361, #Q4365): a job of a project connected to GitHub needs no `gh`
   * sign-in there.
   */
  githubTokens?: boolean;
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
}

/**
 * What core's Agent host service registers (#Q3985): the Agent hosts a
 * project may run its agent jobs on, its own and those lent to it. A run
 * that names none takes the project's default (#Q4636).
 */
export interface AgentHostDirectory {
  list(projectId: number): Promise<AgentHostRef[]>;
}

/**
 * What turns a host's Agent role on or off (#E175): registered by the
 * Agent host service, which checks the host when the role comes on.
 * `HostController` sets the role through {@link HostJobs.setAgentHost}.
 */
export interface AgentHostRole {
  set(host: Host, on: boolean, userId?: string): Promise<void>;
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
 * Decides whether a `host:read` viewer may see a restricted job (such as a
 * private or personal chat session job, #Q4893).
 */
export interface HostJobVisibilityGuard {
  canRead(job: HostJobVisibilityRef, userId: string): Promise<boolean>;
}

/**
 * The port other modules start a host job through (#Q3984): jobs live in
 * Ship, beside `hosts` and `host_commands`, and no feature module imports
 * another, so the queue registers here and the agent kind (core's
 * `AgentJobService`) reaches it through this class. With Ship absent, starting a job throws:
 * there is no host to run it on.
 *
 * The key issuer is core's own (#Q3995), registered beside it.
 */
export class HostJobs {
  protected queue?: HostJobQueue;
  protected issuer?: HostJobKeyIssuer;
  protected agents?: AgentHostDirectory;
  protected agentRole?: AgentHostRole;
  protected visibilityGuards: HostJobVisibilityGuard[] = [];

  public registerAgentHosts(agents: AgentHostDirectory): void {
    if (this.agents) {
      throw new AlephaError("An Agent host directory is already registered");
    }
    this.agents = agents;
  }

  public registerAgentHostRole(role: AgentHostRole): void {
    if (this.agentRole) {
      throw new AlephaError("An Agent host role is already registered");
    }
    this.agentRole = role;
  }

  /**
   * Turns a host's Agent role on or off (#E175). Without a registered role
   * (no `@lore/prompts`), turning it on is refused and turning it off has
   * nothing to do.
   */
  public async setAgentHost(
    host: Host,
    on: boolean,
    userId?: string,
  ): Promise<void> {
    if (!this.agentRole) {
      if (on) throw new AgentJobsUnavailableError();
      return;
    }
    await this.agentRole.set(host, on, userId);
  }

  /**
   * The Agent hosts a project may run its agent jobs on, each with the
   * agent CLIs it reports (#Q4223). Empty without one: the agent entries
   * hide, and an agent job refuses to start.
   */
  public async agentHosts(projectId: number): Promise<AgentHostRef[]> {
    return (await this.agents?.list(projectId)) ?? [];
  }

  /**
   * The project's default Agent host (#Q4636): the one set by hand while it
   * is still one of its Agent hosts, else the oldest of them (created or
   * lent first), so a project that has one always has a default.
   */
  public async defaultAgentHost(
    projectId: number,
    defaultHostId?: string | null,
  ): Promise<AgentHostRef | undefined> {
    const hosts = await this.agentHosts(projectId);
    return (
      hosts.find((host) => host.id === defaultHostId) ??
      [...hosts].sort(
        (a, b) => Date.parse(a.addedAt ?? "") - Date.parse(b.addedAt ?? ""),
      )[0]
    );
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
   * Registers a visibility guard restricting which `host:read` viewers may see
   * sensitive jobs such as private/personal chat sessions (#Q4893).
   */
  public registerVisibilityGuard(guard: HostJobVisibilityGuard): void {
    this.visibilityGuards.push(guard);
  }

  /**
   * Returns whether `userId` may read `job` (#Q4893). Non-chat jobs are open
   * to any `host:read` member unless a guard denies them; `chat`-lane jobs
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
  ): Promise<HostJobSummary[]> {
    return (
      (await this.queue?.ofSubject(projectId, subjectType, subjectId)) ?? []
    );
  }

  public async cancel(jobId: string, by?: string): Promise<HostJobSummary> {
    return this.need().cancel(jobId, by);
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
