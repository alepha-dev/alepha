import { $hook, $inject, Alepha, z } from "alepha";
import { FileService } from "alepha/api/files";
import { BackgroundTaskProvider } from "alepha/background";
import { CryptoProvider } from "alepha/crypto";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import {
  $repository,
  DatabaseProvider,
  type PgQueryWhere,
  sql,
} from "alepha/orm";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "alepha/server";

import {
  type MachineJobOutcome,
  machineJobOutcomeSchema,
} from "../../machine/schemas/machineFrameSchemas.ts";
import { hostJobLogs } from "../entities/hostJobLogs.ts";
import { type HostJob, hostJobs } from "../entities/hostJobs.ts";
import {
  type MachineCommand,
  machineCommands,
} from "../entities/machineCommands.ts";
import { machineInventories } from "../entities/machineInventories.ts";
import { machineProjects } from "../entities/machineProjects.ts";
import { type Machine, machines } from "../entities/machines.ts";
import { projects } from "../entities/projects.ts";
import { AgentJobPace } from "../schemas/AgentJobPace.ts";
import type { AgentJobStepsValue } from "../schemas/agentJobStepsSchema.ts";
import {
  agentSpecOf,
  DEFAULT_AGENT,
  modelBelongsTo,
} from "../schemas/agentRegistry.ts";
import { AgentTranscript } from "../schemas/AgentTranscript.ts";
import type { HostJobTool } from "../schemas/hostInventoryJobsSchema.ts";
import type { HostJobTotals } from "../schemas/hostJobTotalsSchema.ts";
import type { HostJobUsual } from "../schemas/hostJobUsualSchema.ts";
import type { HostJobKind } from "../schemas/hostJobValues.ts";
import {
  HOST_JOB_CHANGED,
  HOST_JOB_TERMINAL,
} from "../schemas/hostJobValues.ts";
import type { HostLogFrame } from "../schemas/hostLogFrameSchema.ts";
import {
  isGitHubRepository,
  jobRepositoryOf,
} from "../schemas/jobRepository.ts";
import { AccountCreditService } from "./AccountCreditService.ts";
import { AccountQuotaService } from "./AccountQuotaService.ts";
import { AgentAccountService } from "./AgentAccountService.ts";
import {
  AgentJobGitHub,
  type AgentJobGitHubCredential,
} from "./AgentJobGitHub.ts";
import { type AgentJobStepsJob, AgentJobSteps } from "./AgentJobSteps.ts";
import { BestEffort } from "./BestEffort.ts";
import { BoundParameters } from "./BoundParameters.ts";
import type { CodeForgeGitToken } from "./CodeForgeRegistry.ts";
import { CoreBuckets } from "./CoreBuckets.ts";
import {
  HostJobs,
  type HostJobRequest,
  type HostJobSummary,
} from "./HostJobs.ts";
import { MachineCommandService } from "./MachineCommandService.ts";
import { MemberFeed } from "./MemberFeed.ts";
import { ProjectAudience } from "./ProjectAudience.ts";
import { UnfinishedJobCheck } from "./UnfinishedJobCheck.ts";

/**
 * A job a host socket already resolved from a frame's command id
 * ({@link HostJobService.appendLog}): its id, and when its stream last spoke.
 */
export interface HostLogJob {
  jobId: string;
  lastEventAt?: string;
}

/**
 * The runners part of a machine's inventory (`bay/src/runners/Runners.ts`):
 * who its jobs run as, each lane's width, and the tools its jobs user has.
 * `error` when the machine could not tell who runs its jobs.
 */
export interface MachineRunners {
  user?: string;
  asSelf?: boolean;
  running?: string[];
  lanes?: { write?: number; read?: number; chat?: number };
  tools?: HostJobTool[];
  error?: string;
}

/**
 * The host job queue (#Q3984): one row per run in `host_jobs`, carried to
 * the machine as a `job-run` host command, its log kept as it streams.
 *
 * Registered on core's `HostJobs` port at construction, so Build's agent
 * kind starts jobs without importing Ship.
 *
 * Rules:
 * - **Two lanes per host** (#Q4525), each oldest first, the others waiting
 *   `queued`: the write jobs, up to the host's `--max-jobs` at a time
 *   (#Q4249, one when it reports none), and every other job, up to its
 *   `--max-read-jobs`. A job that changes no code never waits behind one
 *   that does. A host that reports no `--max-read-jobs` has one lane, of
 *   `--max-jobs`. A queued job whose workspace a running write job holds
 *   waits for it. A job the host acks
 *   `busy` (its slots full, its workspace held) goes back to the queue and is
 *   dispatched again only once a job of that host ends.
 * - A host takes jobs only with `jobsAllowed`, and only for its home
 *   project or a project it is lent to.
 * - The job follows its command: `running` when the machine picks it up,
 *   then the terminal status its ack carries (`timed_out` and `cancelled`
 *   included), or `failed` when the sweep gives up on the command.
 * - At the end the log is written whole to the bucket, its rows dropped,
 *   the job's key revoked, `host:job:ended` emitted and the host's next job
 *   dispatched.
 */
export class HostJobService {
  /**
   * How long a job's log is kept in the bucket.
   */
  public static readonly LOG_TTL_DAYS = 30;

  /**
   * How far the chain guard walks `startedByJobId`.
   */
  public static readonly MAX_CHAIN = 20;

  /**
   * How many of a subject's jobs `ofSubject` answers, the newest first.
   */
  public static readonly SUBJECT_JOBS = 20;

  protected readonly log = $logger();
  protected readonly jobs = $repository(hostJobs);
  protected readonly logs = $repository(hostJobLogs);
  protected readonly machines = $repository(machines);
  protected readonly commandRows = $repository(machineCommands);
  protected readonly loans = $repository(machineProjects);
  protected readonly inventories = $repository(machineInventories);
  protected readonly projects = $repository(projects);
  protected readonly commands = $inject(MachineCommandService);
  protected readonly bound = $inject(BoundParameters);
  protected readonly files = $inject(FileService);
  protected readonly port = $inject(HostJobs);
  protected readonly stepsPort = $inject(AgentJobSteps);
  protected readonly unfinished = $inject(UnfinishedJobCheck);
  protected readonly credit = $inject(AccountCreditService);
  protected readonly bestEffort = $inject(BestEffort);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly alepha = $inject(Alepha);
  protected readonly crypto = $inject(CryptoProvider);
  protected readonly databaseProvider = $inject(DatabaseProvider);
  protected readonly feed = $inject(MemberFeed);
  protected readonly audience = $inject(ProjectAudience);
  protected readonly background = $inject(BackgroundTaskProvider);
  protected readonly github = $inject(AgentJobGitHub);
  protected readonly agentAccounts = $inject(AgentAccountService);
  protected readonly quota = $inject(AccountQuotaService);

  constructor() {
    this.port.registerQueue({
      start: (request) => this.start(request),
      text: (id, stream) => this.text(id, stream),
      readLog: (id, after) => this.readLog(id, after),
      sendMessage: (id, message, by) => this.sendChatMessage(id, message, by),
      get: async (id) => {
        const job = await this.jobs.findOne({ where: { id: { eq: id } } });
        return job ? this.summary(job) : undefined;
      },
      active: async (projectId, subjectType, subjectId) => {
        const job = await this.jobs.findOne({
          where: {
            projectId: { eq: projectId },
            subjectType: { eq: subjectType },
            subjectId: { eq: subjectId },
            status: { inArray: ["queued", "running"] },
          },
        });
        return job ? this.summary(job) : undefined;
      },
      ofSubject: async (projectId, subjectType, subjectId) => {
        const rows = await this.jobs.findMany({
          where: {
            projectId: { eq: projectId },
            subjectType: { eq: subjectType },
            subjectId: { eq: subjectId },
          },
          orderBy: [{ column: "queuedAt", direction: "desc" }],
          limit: HostJobService.SUBJECT_JOBS,
        });
        return rows.map((job) => this.summary(job));
      },
      cancel: async (id, by) => this.summary(await this.cancel(id, by)),
      chainHolds: (id, kind) => this.chainHolds(id, kind),
      removeWorkspaces: (projectId, workspace) =>
        this.removeWorkspaces(projectId, workspace),
    });
  }

  /**
   * Refuses a host that cannot run a job for this project, returning its
   * reported runners inventory so {@link start} can pass it to {@link pump}
   * without a second read (#Q5391).
   */
  public async assertRuns(
    machine: Machine,
    projectId: number,
  ): Promise<MachineRunners> {
    const runners = await this.runnersOf(machine.id);
    if (!runners || runners.error) {
      throw new ForbiddenError(
        runners?.error
          ? `Machine "${machine.slug}" runs no job: ${runners.error}`
          : `Machine "${machine.slug}" runs no job: run \`bay set runners:enabled true\` on it first`,
      );
    }
    if (machine.projectId !== projectId) {
      const loan = await this.loans.findOne({
        where: { machineId: { eq: machine.id }, projectId: { eq: projectId } },
      });
      if (!loan) {
        throw new ForbiddenError(
          `Machine "${machine.slug}" is neither this project's nor lent to it`,
        );
      }
    }
    return runners;
  }

  /**
   * The runners part of a machine's last inventory (#Q4968): who its jobs
   * run as, its lanes and the tools its jobs user has. Undefined while the
   * machine runs no job (`runners:enabled` off) or never reported.
   */
  public async runnersOf(
    machineId: string,
  ): Promise<MachineRunners | undefined> {
    const row = await this.inventories.findOne({
      where: { machineId: { eq: machineId } },
    });
    const part = row?.data?.runners;
    if (!part || typeof part !== "object") return undefined;
    return part as MachineRunners;
  }

  /**
   * Queues a job and dispatches it when its machine is free.
   */
  public async start(request: HostJobRequest): Promise<HostJobSummary> {
    const machine = await this.machines.findOne({
      where: { id: { eq: request.machineId } },
    });
    if (!machine) {
      throw new NotFoundError("No such machine");
    }
    const runners = await this.assertRuns(machine, request.projectId);
    await this.assertNotFrozen(request);
    const created = await this.jobs.create({
      ...(request.id ? { id: request.id } : {}),
      projectId: request.projectId,
      machineId: machine.id,
      kind: request.kind,
      input: request.input,
      startedBy: request.startedBy,
      startedByJobId: request.startedByJobId,
      subjectType: request.subjectType,
      subjectId: request.subjectId,
      ...(request.prompt ? { prompt: request.prompt } : {}),
      ...(request.promptHash ? { promptHash: request.promptHash } : {}),
      ...(request.args ? { args: request.args } : {}),
      ...(request.cause ? { cause: request.cause } : {}),
      queuedAt: this.now(),
    });
    // The one status write outside {@link transition}: the row is born
    // `queued`, and told as such.
    this.announce(created, created.status);
    await this.pump(machine.id, { machine, runners });
    return this.summary(await this.getRow(created.id));
  }

  /**
   * The lane a job runs in (#Q4525, #Q4892): `write` for an agent job that
   * changes code, `chat` for a persistent chat session, and `read` for every
   * other one. Bay sorts a job the same way, from the spec it pulls.
   */
  public lane(job: Pick<HostJob, "kind" | "input">): "read" | "write" | "chat" {
    return HostJobService.laneOf(job);
  }

  /** {@link lane}, for a reader with no queue at hand. */
  public static laneOf(
    job: Pick<HostJob, "kind" | "input">,
  ): "read" | "write" | "chat" {
    if (job.kind !== "agent") return "read";
    // Named on the job since #Q4586 (`chat` added in #Q4892).
    if (job.input.lane) return job.input.lane;
    return job.input.source?.mode === "write" ? "write" : "read";
  }

  /**
   * Dispatches the machine's oldest queued jobs, up to its free slots, lane
   * by lane (#Q4525, #Q4892): each lane's width is the machine's
   * `runners:concurrency` for it, as its inventory reports, less the jobs of
   * that lane running. A job the machine acked busy waits for a job of that
   * machine to end ({@link end} clears it), and a job whose workspace a
   * running write job holds waits for that job. A machine whose Bay is
   * restarting or upgrading gets nothing ({@link stopping}).
   */
  public async pump(
    machineId: string,
    loaded?: { machine?: Machine; runners?: MachineRunners },
  ): Promise<void> {
    const machine =
      loaded?.machine ??
      (await this.machines.findOne({
        where: { id: { eq: machineId } },
      }));
    if (!machine) {
      return;
    }
    if (await this.stopping(machineId)) {
      return;
    }
    const runners = loaded?.runners ?? (await this.runnersOf(machineId));
    const running = await this.jobs.findMany({
      where: { machineId: { eq: machineId }, status: { eq: "running" } },
    });
    const width = (lane: "write" | "read" | "chat") =>
      Math.max(1, runners?.lanes?.[lane] ?? 1);
    const runningIn = (lane: "write" | "read" | "chat") =>
      running.filter((job) => this.lane(job) === lane).length;
    const free = {
      write: width("write") - runningIn("write"),
      read: width("read") - runningIn("read"),
      chat: width("chat") - runningIn("chat"),
    };
    const laneOf = (job: HostJob): "write" | "read" | "chat" => this.lane(job);
    if (free.write <= 0 && free.read <= 0 && free.chat <= 0) {
      return;
    }
    const queued = await this.jobs.findMany({
      where: { machineId: { eq: machineId }, status: { eq: "queued" } },
      orderBy: [{ column: "queuedAt", direction: "asc" }],
      limit: 50,
    });
    // A workspace a running job that changes code holds, by its lane
    // (#Q4586): a work job with no source holds its own as much as one that
    // writes on a worktree.
    const held = new Set(
      running
        .filter((job) => this.lane(job) === "write")
        .map((job) => `${job.projectId}/${job.input.workspace ?? ""}`),
    );
    for (const next of queued) {
      if (free.write <= 0 && free.read <= 0 && free.chat <= 0) break;
      if (next.busyAt) continue;
      // A full lane holds its own jobs back, never the other lane's.
      const lane = laneOf(next);
      if (free[lane] <= 0) continue;
      const workspace = `${next.projectId}/${next.input.workspace ?? ""}`;
      if (next.kind === "agent" && held.has(workspace)) continue;
      // Claimed first, by one conditional write: a second pump racing this
      // one finds the row no longer queued, and a job moved to another
      // machine since this list was read (#Q5293) is no longer this one's.
      if (
        !(await this.transition(next, { status: "running" }, ["queued"], {
          machineId,
        }))
      ) {
        continue;
      }
      const refusal = await this.refusalOf(runners, next).catch((error) =>
        error instanceof Error
          ? `Lore could not check the job before it started: ${error.message}`
          : "Lore could not check the job before it started",
      );
      if (refusal) {
        await this.end(next.id, { status: "failed", reason: refusal });
        continue;
      }
      free[lane] -= 1;
      if (this.lane(next) === "write") held.add(workspace);
      try {
        const command = await this.commands.enqueue(
          machine,
          {
            kind: "job-run",
            payload: { app: "", environment: "", jobId: next.id },
            // Timed by the sweep against the job's own time (#Q4718), not
            // Bay's twelve-hour ceiling: a job Bay failed to end is failed
            // at its timeout plus the margin, not hours later.
            timeoutSeconds:
              next.input.timeoutSeconds + HostJobService.RUN_MARGIN_SECONDS,
          },
          next.startedBy,
        );
        // Only while it is still claimed (#Q4432): a busy ack can land before
        // this write and send the job back to the queue, which must not keep
        // the command it gave up.
        await this.jobs.updateMany(
          { id: { eq: next.id }, status: { eq: "running" } },
          { commandId: command.id },
        );
      } catch (error) {
        await this.end(next.id, {
          status: "failed",
          reason:
            error instanceof Error
              ? error.message.slice(0, 2000)
              : "The machine refused the job",
        });
      }
    }
  }

  /**
   * The commands that stop the machine's Bay (#Q5290): its stop kills every
   * job it runs, so none is dispatched while one is open. Bay refuses a
   * `job-run` busy too from the moment it decides to stop, for the one sent
   * before the command was.
   */
  public static readonly STOPPING_KINDS = ["bay-restart", "upgrade"] as const;

  /**
   * Whether a command that stops the machine's Bay is open: the queue waits
   * until it settles ({@link onCommandProgressed} pumps it then), or until
   * the command sweep fails it past its time.
   */
  protected async stopping(machineId: string): Promise<boolean> {
    const open = await this.commandRows.findOne({
      where: {
        machineId: { eq: machineId },
        kind: { inArray: [...HostJobService.STOPPING_KINDS] },
        status: { inArray: ["pending", "sent", "running"] },
      },
    });
    return open !== undefined;
  }

  /**
   * How long a job acked busy waits for one of its host's jobs to end
   * before the sweep offers it again: a host whose jobs Lore did not start
   * (its operator's own) ends none Lore hears of.
   */
  public static readonly BUSY_WAIT_MS = 15 * 60_000;

  /**
   * How a job sent back to the queue after its pull failed starts its
   * reason (#Q5204): read again, it is never sent back twice.
   */
  public static readonly PULL_RETRY = "Queued again, its first pull failed:";

  /**
   * What a `job-run` command gets beyond its job's own time before the
   * sweep fails it (#Q4718): Bay's deadline covers the clone and the run,
   * and its kill, its wait for the output and its last log drain take
   * seconds; the rest is slack for a host that reconnects late with the
   * ack.
   */
  public static readonly RUN_MARGIN_SECONDS = 600;

  /**
   * How often a running job's `lastEventAt` is written (#Q4718): a log
   * frame arrives every half second while the agent talks, and the field
   * only has to tell a silent job from a busy one.
   */
  public static readonly LAST_EVENT_EVERY_MS = 15_000;

  /**
   * The spec the machine pulls for a job-run, Bay's `jobSpec`, built when
   * it is pulled: the job key is minted now and exists nowhere else, and
   * the MCP URL is on the origin the machine asked on, which is the Lore it
   * is connected to (Bay refuses any URL off that origin). A second pull,
   * after a redelivery, mints a fresh key and the issuer revokes the first.
   */
  public async spec(
    job: HostJob,
    origin: string,
  ): Promise<Record<string, unknown>> {
    const input = job.input;
    // The agent CLI and its model (#Q4219): Bay builds the command line from
    // its adapter for that agent; no model leaves the CLI's own default.
    const agent = {
      agent: input.agent ?? HostJobService.DEFAULT_AGENT,
      ...(input.model ? { model: input.model } : {}),
    };
    // The agent account (#Q4636), opened now into the spec and nowhere else:
    // never in the job's record, its log or an event. Only to a Bay that
    // announces agent accounts; an older one refuses the field.
    // Read the project row once here (#Q5431) so sourceSpec, GitHub detection,
    // and projectDirName share it instead of hitting `projects` three times.
    const [agentAccount, project] = await Promise.all([
      this.agentAccountFor(job),
      this.projects.findOne({ where: { id: { eq: job.projectId } } }),
    ]);
    const source = this.sourceSpecOf(job, project);
    // The job's GitHub token (#Q4365), minted now like the key, never
    // stored: only for a job with code, of a connected project, on a host
    // whose Bay runs job tokens (an older one refuses the field).
    // Only on GitHub (#Q4644), or a repository connected through another
    // forge (GitLab, #Q4971): any other remote is cloned with the host's
    // own credentials.
    const [key, github] = await Promise.all([
      input.key ? this.port.mintKey(this.summary(job), input.key) : undefined,
      source ? this.forgeCredentialFor(job, project) : undefined,
    ]);
    return {
      kind: job.kind,
      ...agent,
      ...(agentAccount ? { agentAccount } : {}),
      // The workspace directory (#Q4218): `<jobs base>/<project>/<workspace>`
      // on the host, kept between runs; its code is the source's (#E173).
      project: this.projectDirNameOf(job.projectId, project),
      workspace: input.workspace ?? HostJobService.DEFAULT_WORKSPACE,
      ...(source ? { source } : {}),
      ...(input.output ? { output: input.output } : {}),
      ...(input.session ? { session: input.session } : {}),
      ...(key ? { key } : {}),
      mcpUrl: `${origin}/mcp`,
      prompt: input.prompt ?? "",
      timeoutSeconds: input.timeoutSeconds,
      // Only to a Bay that guards a silent job (#Q4718): an older one
      // refuses the field. Absent, Bay's own default window.
      ...(input.idleSeconds ? { idleSeconds: input.idleSeconds } : {}),
      ...(github ? { github } : {}),
      // Only to a Bay that claims by it (#Q4586); chat jobs always carry
      // `lane: "chat"` (#Q4892).
      lane: this.lane(job),
    };
  }

  /**
   * The agent account of a job's spec (#Q4636): its variable and value, on a
   * host whose Bay announces agent accounts. Refused, so the pull fails and
   * the job with it, when the account went since the job was queued.
   */
  protected async agentAccountFor(
    job: HostJob,
  ): Promise<{ env: string; value: string } | undefined> {
    const ref = job.input.agentAccount;
    if (!ref) return undefined;
    const agent = job.input.agent ?? HostJobService.DEFAULT_AGENT;
    const spec = agentSpecOf(agent);
    if (spec?.hostOnly) {
      throw new BadRequestError(
        `${spec.name} signs in on the host and takes no agent account`,
      );
    }
    const refusal = await this.agentAccounts.refusalFor(job.projectId, ref);
    if (refusal) throw new BadRequestError(refusal);
    const account = await this.agentAccounts.get(ref.id);
    const mismatch = this.agentMismatch(account, agent);
    if (mismatch) throw new BadRequestError(mismatch);
    await this.bestEffort.run("agent account last use", () =>
      this.agentAccounts.touch(account.id),
    );
    return this.agentAccounts.credentialOf(account);
  }

  /**
   * Why a queued agent job cannot start (#Q4636, #Q4878), checked as it is
   * dispatched so the refusal is a failed job its prompt's history shows:
   * - a project account on a host-only agent, or a revoked/deleted/mismatched
   *   project account (never silently falling back to host login);
   * - an explicit host-login run (`hostLogin` or host-only agent) whose CLI
   *   the host reports missing or `signedIn === false` (letting unknown reach
   *   Bay's fresh probe);
   * - no agent account and no explicit host-login on a host that announces
   *   agent accounts;
   * - a model that does not belong to the agent (accepting any live model
   *   reported by that host's inventory).
   */
  protected async refusalOf(
    runners: MachineRunners | undefined,
    job: HostJob,
  ): Promise<string | undefined> {
    if (job.kind !== "agent") return undefined;
    const tools = runners?.tools;
    const ref = job.input.agentAccount;
    const agent = job.input.agent ?? HostJobService.DEFAULT_AGENT;
    const spec = agentSpecOf(agent);
    const isHostLogin = Boolean(spec?.hostOnly || job.input.hostLogin);
    if (ref) {
      if (spec?.hostOnly) {
        return `${spec.name} signs in on the host and takes no agent account`;
      }
      const refusal = await this.agentAccounts.refusalFor(job.projectId, ref);
      if (refusal) return refusal;
      // A window its last run was refused on, not reset yet (#Q5010).
      const limited = await this.quota.limitedRefusal(ref);
      if (limited) return limited;
      // Out of credit, its retry not come yet (#Q5162).
      const empty = await this.credit.refusal(ref);
      if (empty) return empty;
      const mismatch = this.agentMismatch(
        await this.agentAccounts.get(ref.id),
        agent,
      );
      if (mismatch) return mismatch;
    } else if (isHostLogin) {
      if (!spec) {
        return `Unknown agent "${agent}"`;
      }
      if (tools) {
        const tool = tools.find(
          (it) => it.kind === "agent" && it.name === agent,
        );
        if (!tool || !tool.found || tool.error) {
          return tool?.error
            ? `${spec.name} is not available on this machine: ${tool.error}`
            : `${spec.name} is not installed on this machine`;
        }
        if (tool.signedIn === false) {
          const cmd = spec.signInCommand ?? agent;
          return `${spec.name} is signed out on this machine: run ${cmd}`;
        }
      }
    } else {
      return HostJobService.NO_AGENT_ACCOUNT;
    }
    const hostModels = tools?.find(
      (it) => it.kind === "agent" && it.name === agent,
    )?.models;
    if (
      job.input.model &&
      !modelBelongsTo(agent, job.input.model, hostModels)
    ) {
      return `The model ${job.input.model} is not a ${agent} model, and ${ref ? `the account ${ref.name}` : "this job"} runs ${agent}: pick one of its models, or none for its default`;
    }
    return undefined;
  }

  /**
   * Why an account cannot sign in a job's agent CLI (#Q4648): a Copilot
   * account never reaches a `claude` run, nor a Claude one a `copilot` run.
   */
  protected agentMismatch(
    account: { name: string; agent: string },
    agent: string,
  ): string | undefined {
    if (account.agent === agent) return undefined;
    return `The agent account "${account.name}" signs in ${account.agent}, and this job runs ${agent}: pick a ${agent} account`;
  }

  /**
   * What a job with no agent account says on a host that needs one.
   */
  public static readonly NO_AGENT_ACCOUNT =
    "No agent account selected: add one in Settings > Accounts, or run `lore account create <name> --provider claude` (or `--provider copilot`)";

  /**
   * The GitHub credential of a job's spec, and the record of which one the
   * job runs with (`input.credential`, Lore's alone): `app` when it carries
   * a token, `host` when its Bay or its project gives none.
   */
  protected async githubFor(
    job: HostJob,
  ): Promise<AgentJobGitHubCredential | undefined> {
    const github = await this.github.forgeCredentialFor(job);
    const credential = github ? "app" : "host";
    if (job.input.credential !== credential) {
      await this.bestEffort.run("job credential", () =>
        this.jobs.updateById(job.id, {
          input: { ...job.input, credential },
        }),
      );
    }
    return github;
  }

  /**
   * A fresh forge-neutral token for a running job (`/git-token`, #Q4970),
   * minted by the forge of its project's repository; undefined once the job
   * ended or when it carries none.
   */
  public async renewGitToken(
    job: HostJob,
  ): Promise<CodeForgeGitToken | undefined> {
    if (job.status !== "running" || job.input.credential !== "app") {
      return undefined;
    }
    return await this.github.gitTokenFor(job);
  }

  /**
   * A job's `source` as Bay reads it (#E173): its mode, ref and branch, and
   * the project's repository as it is when the host pulls the spec. None is
   * left out, so a `none` job reaches a Bay older than sources unchanged.
   */
  protected sourceSpecOf(
    job: HostJob,
    project: { repositoryUrl?: string | null } | undefined,
  ): Record<string, unknown> | undefined {
    const source = job.input.source;
    if (!source || source.mode === "none") return undefined;
    // Any git remote since #Q4644, as the project names it: GitHub's in
    // its canonical form, anything else as typed.
    const remote = jobRepositoryOf(project?.repositoryUrl);
    const repository = remote ? (this.localRepository() ?? remote) : undefined;
    return {
      mode: source.mode,
      ...(repository ? { repository } : {}),
      ...(source.ref ? { ref: source.ref } : {}),
      ...(source.branch ? { branch: source.branch } : {}),
      // A continued write job (#Q4340): sent only then, since a Bay before
      // it refuses the field.
      ...(source.resume ? { resume: true } : {}),
    };
  }

  /**
   * Whether the project's repository is on GitHub, where a job token and pull
   * request refs exist (#Q4644).
   */
  protected isGitHubProject(
    project: { repositoryUrl?: string | null } | undefined,
  ): boolean {
    const remote = jobRepositoryOf(project?.repositoryUrl);
    return remote !== undefined && isGitHubRepository(remote);
  }

  /**
   * Resolves the forge credential for a job with code: GitHub when the
   * project's remote is on GitHub, or another connected forge (e.g. GitLab).
   */
  protected async forgeCredentialFor(
    job: HostJob,
    project: { repositoryUrl?: string | null } | undefined,
  ): Promise<AgentJobGitHubCredential | undefined> {
    if (
      !this.isGitHubProject(project) &&
      !(await this.github.onOtherForge(job.projectId))
    ) {
      return undefined;
    }
    return await this.githubFor(job);
  }

  /**
   * The local repository a spec names in place of the project's GitHub one:
   * the e2e suite's way in (`JOBS_DEV_REPOSITORY_PATH`), with a dev Bay that
   * accepts a path (a dev build, #Q4640). Nothing else sets it, and a
   * released Bay refuses a path whatever Lore sends.
   */
  protected localRepository(): string | undefined {
    const path = this.alepha.env.JOBS_DEV_REPOSITORY_PATH;
    return typeof path === "string" && path.startsWith("/") ? path : undefined;
  }

  /**
   * The agent CLI of a job that names none.
   */
  public static readonly DEFAULT_AGENT = DEFAULT_AGENT;

  /**
   * The workspace of an agent job that names none.
   */
  public static readonly DEFAULT_WORKSPACE = "default";

  /**
   * The directory a project's workspaces live under on a host: its slug,
   * or its id when it has none (Bay takes `[a-z0-9][a-z0-9_-]*`).
   */
  public async projectDirName(projectId: number): Promise<string> {
    const project = await this.projects.findOne({
      where: { id: { eq: projectId } },
    });
    return this.projectDirNameOf(projectId, project);
  }

  protected projectDirNameOf(
    projectId: number,
    project: { slug?: string | null } | undefined,
  ): string {
    const slug = project?.slug ?? "";
    return /^[a-z0-9][a-z0-9_-]{0,62}$/.test(slug) ? slug : String(projectId);
  }

  /**
   * Asks every host that ran a job for this project to delete its job
   * workspaces, or one of them (#Q4218): a deleted project's clones, a done
   * quest's build directory. A host that is gone or refuses is skipped: the
   * workspace is disk, never data, and `bay jobs workspace rm` removes it by
   * hand.
   */
  public async removeWorkspaces(
    projectId: number,
    workspace?: string,
  ): Promise<number> {
    const ran = await this.jobs.findMany({
      where: { projectId: { eq: projectId }, kind: { eq: "agent" } },
    });
    const machineIds = [
      ...new Set(
        ran
          .filter((job) => !workspace || job.input.workspace === workspace)
          .map((job) => job.machineId)
          .filter(Boolean),
      ),
    ] as string[];
    if (!machineIds.length) return 0;
    const project = await this.projectDirName(projectId);
    let asked = 0;
    for (const machine of await this.machines.findMany({
      where: { id: { inArray: machineIds } },
    })) {
      try {
        await this.commands.enqueue(machine, {
          kind: "job-workspace-remove",
          payload: {
            app: "",
            environment: "",
            project,
            ...(workspace ? { workspace } : {}),
          },
        });
        asked++;
      } catch (error) {
        this.log.warn("could not ask a machine to remove job workspaces", {
          machine: machine.slug,
          error,
        });
      }
    }
    return asked;
  }

  /**
   * The machine a job runs on.
   */
  protected async machineOf(job: Pick<HostJob, "machineId">): Promise<Machine> {
    const machine = job.machineId
      ? await this.machines.findOne({ where: { id: { eq: job.machineId } } })
      : undefined;
    if (!machine) {
      throw new NotFoundError("No such machine");
    }
    return machine;
  }

  /**
   * Cancels a job: a queued one ends at once, a running one is sent a
   * `job-cancel` and ends when the machine says it has. A running one whose
   * command already ended ends at once: nobody would answer the cancel.
   */
  public async cancel(jobId: string, by?: string): Promise<HostJob> {
    const job = await this.getRow(jobId);
    if (HOST_JOB_TERMINAL.includes(job.status)) {
      return job;
    }
    if (job.status === "queued" || !job.commandId) {
      return this.end(job.id, {
        status: "cancelled",
        reason: "Cancelled before it started",
      });
    }
    // Its command already ended, so no machine will answer a cancel: the
    // ack that should have ended the job was lost (#Q5140).
    const command = await this.commandRows.findOne({
      where: { id: { eq: job.commandId } },
    });
    if (!command || command.status === "done" || command.status === "failed") {
      return this.end(job.id, {
        status: "cancelled",
        reason: command
          ? `Cancelled after its run had already ended (${command.status}${command.reason ? `: ${command.reason}` : ""})`
          : "Cancelled: its run is gone",
      });
    }
    const machine = await this.machineOf(job);
    await this.commands.enqueue(
      machine,
      {
        kind: "job-cancel",
        payload: { app: "", environment: "", jobCommandId: job.commandId },
      },
      by,
    );
    return job;
  }

  /**
   * Moves a job that is still queued to another machine (#Q5293): one a
   * busy or offline machine holds back. Only while it is `queued` with no
   * command sent, by one conditional write, so a dispatch racing it wins
   * cleanly: the job then runs where it was, and the move is refused. The
   * target must run jobs for the job's project (`assertRuns`), and take
   * this one: an agent it cannot start there (`refusalOf`, against the
   * target's own runners) is refused now, not failed at dispatch. A job
   * tied to its machine stays: a chat session, a resumed conversation, or
   * a write continued in the worktree its machine kept.
   *
   * Only this job moves: a prompt's machine pin, which chose its machine,
   * is left as it is. Both machines are pumped: the target may start it at
   * once, and the old one has a queued slot freed.
   */
  public async move(jobId: string, machineId: string): Promise<HostJob> {
    const job = await this.getRow(jobId);
    if (job.status !== "queued" || job.commandId) {
      throw new ConflictError(
        `Job ${job.id} is ${job.status}: only a queued job can move to another machine`,
      );
    }
    const target = await this.machines.findOne({
      where: { id: { eq: machineId } },
    });
    if (!target) {
      throw new NotFoundError("No such machine");
    }
    if (target.id === job.machineId) {
      return job;
    }
    // A machine neither the project's nor lent to it does not exist for
    // this member: never its slug or its runners' error (`assertRuns` says
    // both, for the project's own).
    if (
      target.projectId !== job.projectId &&
      !(await this.loans.findOne({
        where: {
          machineId: { eq: target.id },
          projectId: { eq: job.projectId },
        },
      }))
    ) {
      throw new NotFoundError("No such machine");
    }
    if (this.lane(job) === "chat") {
      throw new ConflictError(
        "A chat's turn runs on the project's Agent host, where its conversation is: it cannot move",
      );
    }
    if (job.input.session?.resume) {
      throw new ConflictError(
        "This job resumes a conversation kept on its machine: it cannot move",
      );
    }
    if (job.input.source?.resume) {
      throw new ConflictError(
        "This job continues the worktree its machine kept, uncommitted changes included: it cannot move",
      );
    }
    await this.assertRuns(target, job.projectId);
    const refusal = await this.refusalOf(await this.runnersOf(target.id), job);
    if (refusal) {
      throw new BadRequestError(
        `Job ${job.id} cannot run on "${target.slug}": ${refusal}`,
      );
    }
    const written = await this.jobs.updateMany(
      {
        id: { eq: job.id },
        status: { eq: "queued" },
        commandId: { isNull: true },
      },
      // The old machine's busy ack says nothing of the new one.
      { machineId: target.id, busyAt: null } as Parameters<
        typeof this.jobs.updateMany
      >[1],
    );
    if (Array.isArray(written) ? written.length === 0 : !written) {
      const now = await this.getRow(job.id);
      throw new ConflictError(
        `Job ${job.id} is ${now.status}: it started before it could move`,
      );
    }
    this.log.info("Host job moved", {
      jobId: job.id,
      from: job.machineId,
      to: target.id,
    });
    // Told on both machines' feeds: the old one's console drops it, the new
    // one's lists it.
    this.announce(job, "queued");
    this.announce({ ...job, machineId: target.id }, "queued");
    await this.pump(target.id);
    if (job.machineId) await this.pump(job.machineId);
    return this.getRow(job.id);
  }

  /**
   * Refuses a job not started by a member's own hand while the project's
   * jobs are frozen (#Q4917): a prompt's trigger, the pull request
   * lander's follow-up, a job's chain.
   */
  protected async assertNotFrozen(request: HostJobRequest): Promise<void> {
    if (request.byHand) return;
    if (!(await this.frozenAt(request.projectId))) return;
    throw new ConflictError(
      "Jobs are frozen in this project: only a run by hand starts one until they are unfrozen",
    );
  }

  /**
   * When the project's jobs were frozen (#Q4917), or nothing.
   */
  public async frozenAt(projectId: number): Promise<string | undefined> {
    const project = await this.projects.findOne({
      where: { id: { eq: projectId } },
    });
    return project?.jobsFrozenAt ?? undefined;
  }

  /**
   * Freezes the project's jobs, or unfreezes them (#Q4917). Freezing
   * cancels every queued job of the project and answers how many; a
   * running job is left to finish. Freezing a frozen project keeps its
   * first time, and sweeps the queue again.
   */
  public async freeze(
    projectId: number,
    frozen: boolean,
    by?: string,
  ): Promise<{ frozenAt?: string; cancelled: number }> {
    if (!frozen) {
      await this.projects.updateById(projectId, {
        jobsFrozenAt: null as never,
      });
      return { cancelled: 0 };
    }
    const frozenAt =
      (await this.frozenAt(projectId)) ?? this.dateTime.nowISOString();
    await this.projects.updateById(projectId, { jobsFrozenAt: frozenAt });
    const queued = await this.jobs.findMany({
      where: { projectId: { eq: projectId }, status: { eq: "queued" } },
    });
    let cancelled = 0;
    for (const job of queued) {
      if ((await this.cancel(job.id, by)).status === "cancelled") cancelled++;
    }
    return { frozenAt, cancelled };
  }

  /**
   * Whether a member can poke the job now (#Q4456): an agent job running
   * a stream run (never a chat-lane session or a JSON run) on a host whose
   * Bay says its agent reads messages while it runs. Chat-lane jobs are never
   * externally pokeable (#Q4893): only the chat session owner's turns write
   * to their stdin.
   */
  public pokeable(job: HostJob, tools?: HostJobTool[]): boolean {
    if (job.kind !== "agent" || job.status !== "running" || !job.commandId) {
      return false;
    }
    if (this.lane(job) === "chat") return false;
    if (job.input.output === "json") return false;
    const agent = job.input.agent ?? HostJobService.DEFAULT_AGENT;
    return (
      tools?.some(
        (tool) => tool.kind === "agent" && tool.name === agent && tool.messages,
      ) ?? false
    );
  }

  /**
   * Enqueues a `job-message` for a running `chat`-lane job (#Q4893),
   * returning the command id so the chat session can detect async
   * finishing-job refusals and fall back to `--resume`.
   */
  public async sendChatMessage(
    jobId: string,
    message: string,
    by?: string,
  ): Promise<string> {
    const job = await this.getRow(jobId);
    if (
      job.kind !== "agent" ||
      this.lane(job) !== "chat" ||
      job.status !== "running" ||
      !job.commandId
    ) {
      throw new BadRequestError("Chat session job is no longer running");
    }
    const machine = await this.machineOf(job);
    const command = await this.commands.enqueue(
      machine,
      {
        kind: "job-message",
        payload: {
          app: "",
          environment: "",
          jobCommandId: job.commandId,
          message,
        },
      },
      by,
    );
    return command.id;
  }

  /**
   * Sends a member's message to a running agent job (#Q4456), as a
   * `job-message` Bay writes to the agent's stdin. Refused for a job that is
   * not running, or whose agent or Bay reads no message while it runs.
   */
  public async poke(
    jobId: string,
    message: string,
    by?: string,
  ): Promise<HostJob> {
    const job = await this.getRow(jobId);
    const machine = await this.machineOf(job);
    if (job.status !== "running" || !job.commandId) {
      throw new BadRequestError("Only a running job can be poked");
    }
    if (!this.pokeable(job, (await this.runnersOf(machine.id))?.tools)) {
      throw new BadRequestError(
        `This job's agent takes no message while it runs on machine "${machine.slug}": Poke needs an agent that reads messages while it runs`,
      );
    }
    await this.commands.enqueue(
      machine,
      {
        kind: "job-message",
        payload: {
          app: "",
          environment: "",
          jobCommandId: job.commandId,
          message: message.trim(),
        },
      },
      by,
    );
    return job;
  }

  /**
   * The pokes a job was sent (#Q4456), oldest first: who sent what, and
   * what became of it on the host.
   */
  public async pokesOf(job: HostJob): Promise<
    Array<{
      at: string;
      by?: string;
      message: string;
      status: string;
      reason?: string;
    }>
  > {
    if (!job.commandId || !job.startedAt) return [];
    if (!job.machineId) return [];
    const rows = await this.commandRows.findMany({
      where: {
        machineId: { eq: job.machineId },
        kind: { eq: "job-message" },
        createdAt: { gte: job.startedAt },
      },
      orderBy: { column: "createdAt", direction: "asc" },
      limit: 200,
    });
    return rows
      .filter((row) => row.payload.jobCommandId === job.commandId)
      .map((row) => ({
        at: row.createdAt,
        ...(row.requestedBy ? { by: row.requestedBy } : {}),
        message: row.payload.message ?? "",
        status: row.status,
        ...(row.reason ? { reason: row.reason } : {}),
      }));
  }

  /**
   * Keeps a `log` frame of a job this host runs, one row per offset
   * ({@link keepFrame}), so a replay after a reconnect is harmless; a frame
   * overlapping another at a different offset is resolved when the log is
   * read ({@link assemble}).
   *
   * ⚠️ Never "drop what ends before the last row" (#Q4296): Bay sends up to
   * 64 frames at once and they are kept concurrently, so a frame can land
   * after the one that follows it. That rule threw the earlier frame away,
   * 16 KB cut out of the middle of a long line, which the transcript then
   * printed raw.
   *
   * `known` is the socket's map of the jobs it already resolved, command id
   * to job (#Q4757): a steady frame then costs one write and no read. It is
   * only ever a lookup, never a verdict on the job's status: whether the job
   * still runs is decided by the write itself ({@link keepFrame}), because a
   * cancel is written by another isolate and an ended job's rows are archived
   * and deleted, so a cached "running" would let a late frame recreate them.
   */
  public async appendLog(
    machine: Pick<Machine, "id">,
    frame: HostLogFrame,
    known?: Map<string, HostLogJob>,
  ): Promise<void> {
    let job = known?.get(frame.id);
    if (!job) {
      const row = await this.jobs.findOne({
        where: { commandId: { eq: frame.id }, machineId: { eq: machine.id } },
      });
      if (!row || HOST_JOB_TERMINAL.includes(row.status)) {
        return;
      }
      job = { jobId: row.id, lastEventAt: row.lastEventAt ?? undefined };
      if (known) {
        // A socket outlives a few jobs, not thousands: the oldest goes.
        if (known.size >= HostJobService.KNOWN_JOBS) {
          const oldest = known.keys().next().value;
          if (oldest !== undefined) known.delete(oldest);
        }
        known.set(frame.id, job);
      }
    }
    if (!(await this.keepFrame(job.jobId, frame))) {
      // Nothing written: a frame the row already holds, or a job that ended.
      return;
    }
    await this.trimTail(job.jobId, frame);
    if (frame.data) {
      try {
        await this.alepha.events.emit("host:job:log", {
          jobId: job.jobId,
          stream: frame.stream,
          offset: frame.offset,
          chunk: frame.data,
        });
      } catch (error) {
        this.log.warn("host:job:log handler failed", {
          jobId: job.jobId,
          error,
        });
      }
    }
    // When the stream last spoke (#Q4718), written at most every
    // LAST_EVENT_EVERY_MS: the job page and job_get tell a silent job by it.
    const now = this.dateTime.nowMillis();
    const stale =
      !job.lastEventAt ||
      now - Date.parse(job.lastEventAt) >= HostJobService.LAST_EVENT_EVERY_MS;
    if (frame.truncated || stale) {
      const lastEventAt = new Date(now).toISOString();
      await this.jobs.updateMany(
        { id: { eq: job.jobId }, status: { inArray: ["queued", "running"] } },
        {
          ...(frame.truncated ? { logTruncated: true } : {}),
          ...(stale ? { lastEventAt } : {}),
        },
      );
      if (stale) job.lastEventAt = lastEventAt;
    }
  }

  /**
   * How much of a stream's tail, past Bay's cap, Lore keeps (#Q4910): the
   * job's latest output, beside its start.
   */
  public static readonly TAIL_KEEP_BYTES = 2 * 1024 * 1024;

  /**
   * How far a tail moves between two trims: one delete per this many bytes
   * of a long run's output, not one per frame.
   */
  public static readonly TAIL_TRIM_EVERY = 256 * 1024;

  /**
   * Drops a stream's tail rows older than {@link TAIL_KEEP_BYTES} behind a
   * tail frame (#Q4910), so a run that writes for hours past the cap keeps
   * its start and its latest part, never its whole middle. Only rows past
   * the frame's `head`, which a head row never is; once per
   * {@link TAIL_TRIM_EVERY} bytes.
   */
  protected async trimTail(jobId: string, frame: HostLogFrame): Promise<void> {
    if (frame.head === undefined || frame.offset < frame.head) return;
    const end = frame.offset + this.bytes(frame.data);
    const every = HostJobService.TAIL_TRIM_EVERY;
    if (Math.floor(end / every) === Math.floor(frame.offset / every)) return;
    const below = end - HostJobService.TAIL_KEEP_BYTES;
    if (below <= frame.head) return;
    await this.logs.deleteMany({
      jobId: { eq: jobId },
      stream: { eq: frame.stream },
      offset: { gte: frame.head, lt: below },
    });
  }

  /**
   * How many jobs one socket remembers ({@link appendLog}'s `known`).
   */
  public static readonly KNOWN_JOBS = 32;

  /**
   * A job's log, or the part of one stream past `after` bytes, for its page.
   */
  /**
   * The model a job ran on (#Q4304): the one its input named, or, for an
   * agent job that ended without naming one, the one its agent CLI reported
   * at its start. An ended job's log no longer moves, so reading it once
   * here is the cost of a page open, never of a running job's poll.
   */
  public async modelOf(job: HostJob): Promise<string | undefined> {
    const input = job.input as { model?: string; agent?: string } | undefined;
    if (input?.model) return input.model;
    if (job.kind !== "agent" || !HOST_JOB_TERMINAL.includes(job.status)) {
      return undefined;
    }
    const log = await this.readLog(job.id);
    return AgentTranscript.sessionModel(log.stdout, input?.agent);
  }

  /**
   * Maximum raw UTF-8 bytes returned by one HTTP `getJobLog` response
   * (#Q5494): keeps JSON-encoded payloads comfortably under the 5 MB
   * `response.too-large` runtime rule even for heavily escaped transcripts.
   */
  public static readonly READ_LOG_MAX_BYTES = 1024 * 1024;

  public async readLog(
    jobId: string,
    after: { stdout?: number; stderr?: number } = {},
    options: { maxBytes?: number } = {},
  ): Promise<{
    stdout: string;
    stderr: string;
    next: { stdout: number; stderr: number };
    more: boolean;
  }> {
    const job = await this.getRow(jobId);
    const afterStdout = after.stdout ?? 0;
    const afterStderr = after.stderr ?? 0;
    const maxBytes = options.maxBytes;

    if (job.logFileId) {
      const whole = await this.stored(job);
      const out = this.sliceUtf8(whole.stdout, afterStdout, maxBytes);
      if (out.more) {
        return {
          stdout: out.text,
          stderr: "",
          next: { stdout: out.next, stderr: afterStderr },
          more: true,
        };
      }
      const remaining =
        maxBytes === undefined ? undefined : maxBytes - out.bytes;
      if (remaining !== undefined && remaining <= 0) {
        return {
          stdout: out.text,
          stderr: "",
          next: { stdout: out.next, stderr: afterStderr },
          more: this.bytes(whole.stderr) > afterStderr,
        };
      }
      const err = this.sliceUtf8(whole.stderr, afterStderr, remaining);
      return {
        stdout: out.text,
        stderr: err.text,
        next: { stdout: out.next, stderr: err.next },
        more: err.more,
      };
    }

    const gaps = this.saysGaps(job);
    const out = await this.readStream(jobId, "stdout", afterStdout, {
      gaps,
      maxBytes,
    });
    if (out.more) {
      return {
        stdout: out.text,
        stderr: "",
        next: { stdout: out.next, stderr: afterStderr },
        more: true,
      };
    }
    const remaining = maxBytes === undefined ? undefined : maxBytes - out.bytes;
    if (remaining !== undefined && remaining <= 0) {
      return {
        stdout: out.text,
        stderr: "",
        next: { stdout: out.next, stderr: afterStderr },
        more: await this.hasStreamBytesAfter(jobId, "stderr", afterStderr),
      };
    }
    const err = await this.readStream(jobId, "stderr", afterStderr, {
      gaps,
      maxBytes: remaining,
    });
    return {
      stdout: out.text,
      stderr: err.text,
      next: { stdout: out.next, stderr: err.next },
      more: err.more,
    };
  }

  /**
   * Rows per page when reading a job's `host_job_logs` (#Q5371): bounded to
   * the `db.unbounded-read` limit of 1,000 rows per query.
   */
  public static readonly LOG_PAGE_SIZE = 1000;

  /**
   * Upper bound on one log frame's UTF-8 byte length (#Q5371): `hostJobLogs`
   * caps `data` at 65,536 UTF-16 code units, each encoding to at most 3 UTF-8
   * bytes. A frame starting earlier than `from - MAX_FRAME_OVERLAP_BYTES`
   * cannot overlap `from`.
   */
  protected static readonly MAX_FRAME_OVERLAP_BYTES = 65_536 * 3;

  /**
   * Approximate byte budget per synchronous turn while archiving a large log
   * (#Q5373): yielding every 256 KB keeps each turn well under the 200 ms
   * `loop.blocked` threshold even on a 10+ MB log.
   */
  protected static readonly YIELD_BUDGET_BYTES = 256 * 1024;

  protected static readonly ENCODER = new TextEncoder();
  protected static readonly DECODER = new TextDecoder();

  /**
   * How many of a running job's last log frames a tail read loads (#Q4514).
   */
  public static readonly TAIL_FRAMES = 64;

  /**
   * The last `bytes` of a job's stdout (#Q4514), and where they start: a
   * running job's last line, read without the rest of the log reaching the
   * caller. Its text may begin inside a line.
   */
  public async readTail(
    jobId: string,
    bytes: number,
  ): Promise<{
    stdout: string;
    stderr: string;
    next: { stdout: number; stderr: number };
    start: number;
  }> {
    const job = await this.getRow(jobId);
    if (job.logFileId) {
      const whole = await this.stored(job);
      const size = this.bytes(whole.stdout);
      const start = Math.max(0, size - bytes);
      return {
        stdout: this.tail(whole.stdout, start),
        stderr: "",
        next: { stdout: size, stderr: this.bytes(whole.stderr) },
        start,
      };
    }
    // The last frames only, never the whole log: a frame is a few
    // kilobytes, so the tail lies within the last ones.
    const rows = await this.logs.findMany({
      where: { jobId: { eq: jobId }, stream: { eq: "stdout" } },
      orderBy: [{ column: "offset", direction: "desc" }],
      limit: HostJobService.TAIL_FRAMES,
    });
    const size = rows.reduce(
      (end, row) => Math.max(end, row.offset + this.bytes(row.data)),
      0,
    );
    const start = Math.max(0, size - bytes);
    const out = this.assemble(
      rows.filter((row) => row.offset + this.bytes(row.data) > start),
      "stdout",
      start,
    );
    return {
      stdout: out.text,
      stderr: "",
      next: { stdout: out.next, stderr: 0 },
      start,
    };
  }

  /**
   * One frame's row, keyed by its offset (unique per job and stream), in ONE
   * statement (#Q4757): inserted when the offset is new, its data replaced
   * when a replay at the same offset carries more (#Q4296), and nothing done
   * when the row holds as much. The insert happens only while the job is
   * still queued or running, read in the same statement: a frame that lands
   * after a cancel or after the log was archived writes nothing.
   *
   * Answers whether a row was written. Lengths are compared in characters,
   * which order a replay of the same bytes the same way bytes do.
   */
  protected async keepFrame(
    jobId: string,
    frame: HostLogFrame,
  ): Promise<boolean> {
    if (this.bytes(frame.data) === 0) return false;
    const pg = this.databaseProvider.dialect === "postgresql";
    const typed = (value: unknown, type: string) =>
      pg ? sql`CAST(${value} AS ${sql.raw(type)})` : sql`${value}`;
    const id = this.crypto.randomUUID();
    const now = pg ? this.dateTime.nowISOString() : this.dateTime.nowMillis();
    const rows = await this.logs.query(
      sql`INSERT INTO host_job_logs (id, created_at, job_id, stream, "offset", data)
          SELECT ${typed(id, "uuid")}, ${typed(now, pg ? "timestamptz" : "integer")},
                 ${typed(jobId, "uuid")}, ${frame.stream},
                 ${typed(frame.offset, "integer")}, ${typed(frame.data, "text")}
          WHERE EXISTS (
            SELECT 1 FROM host_jobs
            WHERE host_jobs.id = ${typed(jobId, "uuid")}
              AND host_jobs.status IN ('queued', 'running')
          )
          ON CONFLICT (job_id, stream, "offset") DO UPDATE SET data = excluded.data
          WHERE length(excluded.data) > length(host_job_logs.data)
          RETURNING id`,
      z.object({ id: z.string() }),
    );
    return rows.length > 0;
  }

  /**
   * Reads one stream of a job's unarchived `host_job_logs` past `from` bytes
   * in bounded pages ordered by `offset` (#Q5371). Pushes `from` (less the
   * maximum possible frame overlap) into the SQL filter on the first page so
   * incremental reads skip frames already delivered without missing an
   * overlapping replay at an earlier offset.
   */
  protected async readStream(
    jobId: string,
    stream: "stdout" | "stderr",
    from: number,
    options: { gaps?: boolean; yield?: boolean; maxBytes?: number } = {},
  ): Promise<{ text: string; next: number; bytes: number; more: boolean }> {
    const state = this.createStreamState(from);
    const minOffset = Math.max(
      0,
      from - HostJobService.MAX_FRAME_OVERLAP_BYTES,
    );
    let cursor: number | undefined;
    let sinceYield = 0;
    while (true) {
      const page = await this.logs.findMany({
        where: {
          jobId: { eq: jobId },
          stream: { eq: stream },
          offset: cursor === undefined ? { gte: minOffset } : { gt: cursor },
        },
        orderBy: [{ column: "offset", direction: "asc" }],
        limit: HostJobService.LOG_PAGE_SIZE,
      });
      for (const row of page) {
        if (options.maxBytes !== undefined) {
          const encoded = HostJobService.ENCODER.encode(row.data);
          const end = row.offset + encoded.byteLength;
          if (end <= state.next) {
            sinceYield += encoded.byteLength;
            continue;
          }
          const skip = Math.max(state.next - row.offset, 0);
          const newBytes = encoded.byteLength - skip;
          if (state.bytes > 0 && state.bytes + newBytes > options.maxBytes) {
            return {
              text: state.chunks.join(""),
              next: state.next,
              bytes: state.bytes,
              more: true,
            };
          }
          if (state.bytes === 0 && newBytes > options.maxBytes) {
            if (options.gaps && row.offset > state.next && state.next > 0) {
              const gap = `${state.endsWithNewline ? "" : "\n"}${HostJobService.gapLine(row.offset - state.next)}\n`;
              state.chunks.push(gap);
              state.bytes += this.bytes(gap);
              state.endsWithNewline = true;
            }
            const budget = Math.max(1, options.maxBytes - state.bytes);
            const cut = this.cutUtf8Boundary(
              encoded,
              skip,
              skip + budget,
              encoded.byteLength,
            );
            const piece = HostJobService.DECODER.decode(
              encoded.subarray(skip, cut),
            );
            state.chunks.push(piece);
            state.bytes += cut - skip;
            state.next = row.offset + cut;
            return {
              text: state.chunks.join(""),
              next: state.next,
              bytes: state.bytes,
              more: true,
            };
          }
        }
        sinceYield += this.appendLogRow(state, row, options);
        if (options.yield && sinceYield >= HostJobService.YIELD_BUDGET_BYTES) {
          sinceYield = 0;
          await this.yieldLoop();
        }
      }
      if (page.length < HostJobService.LOG_PAGE_SIZE) {
        break;
      }
      cursor = page[page.length - 1]!.offset;
    }
    return {
      text: state.chunks.join(""),
      next: state.next,
      bytes: state.bytes,
      more: false,
    };
  }

  /**
   * Whether `host_job_logs` holds any unread bytes for `stream` past `from`.
   */
  protected async hasStreamBytesAfter(
    jobId: string,
    stream: "stdout" | "stderr",
    from: number,
  ): Promise<boolean> {
    const minOffset = Math.max(
      0,
      from - HostJobService.MAX_FRAME_OVERLAP_BYTES,
    );
    const rows = await this.logs.findMany({
      where: {
        jobId: { eq: jobId },
        stream: { eq: stream },
        offset: { gte: minOffset },
      },
      orderBy: [{ column: "offset", direction: "desc" }],
      limit: 1,
    });
    const last = rows[0];
    return last !== undefined && last.offset + this.bytes(last.data) > from;
  }

  /**
   * One stream of the log rows, past `from` bytes, in offset order: each
   * byte once, whatever the rows overlap (a replay, a longer frame at the
   * same offset), and the bytes past what the stream holds as `next`.
   * `gaps`, for a log past Bay's cap, says where its middle was left out.
   */
  protected assemble(
    rows: Array<{ stream: string; offset: number; data: string }>,
    stream: "stdout" | "stderr",
    from: number,
    options: { gaps?: boolean } = {},
  ): { text: string; next: number; bytes: number } {
    const filtered = rows.filter((row) => row.stream === stream);
    if (!this.isOffsetOrdered(filtered)) {
      filtered.sort((a, b) => a.offset - b.offset);
    }
    const state = this.createStreamState(from);
    for (const row of filtered) {
      this.appendLogRow(state, row, options);
    }
    return {
      text: state.chunks.join(""),
      next: state.next,
      bytes: state.bytes,
    };
  }

  protected isOffsetOrdered(rows: Array<{ offset: number }>): boolean {
    for (let i = 1; i < rows.length; i += 1) {
      if (rows[i]!.offset < rows[i - 1]!.offset) return false;
    }
    return true;
  }

  protected createStreamState(from: number): {
    chunks: string[];
    next: number;
    bytes: number;
    endsWithNewline: boolean;
  } {
    return { chunks: [], next: from, bytes: 0, endsWithNewline: true };
  }

  protected appendLogRow(
    state: {
      chunks: string[];
      next: number;
      bytes: number;
      endsWithNewline: boolean;
    },
    row: { offset: number; data: string },
    options: { gaps?: boolean } = {},
  ): number {
    const encoded = HostJobService.ENCODER.encode(row.data);
    const end = row.offset + encoded.byteLength;
    if (end <= state.next) return encoded.byteLength;
    if (options.gaps && row.offset > state.next && state.next > 0) {
      // The middle of a run past Bay's cap (#Q4910): its start and its
      // latest part are kept, what lay between is said, not hidden.
      const gap = `${state.endsWithNewline ? "" : "\n"}${HostJobService.gapLine(row.offset - state.next)}\n`;
      state.chunks.push(gap);
      state.bytes += this.bytes(gap);
      state.endsWithNewline = true;
    }
    const skip = Math.max(state.next - row.offset, 0);
    if (skip === 0) {
      state.chunks.push(row.data);
      state.bytes += encoded.byteLength;
      if (row.data.length > 0) {
        state.endsWithNewline = row.data.endsWith("\n");
      }
    } else {
      const piece = HostJobService.DECODER.decode(encoded.subarray(skip));
      state.chunks.push(piece);
      state.bytes += this.bytes(piece);
      if (piece.length > 0) {
        state.endsWithNewline = piece.endsWith("\n");
      }
    }
    state.next = end;
    return encoded.byteLength;
  }

  /**
   * Whether a job's log reads says where its middle was left out: past
   * Bay's cap, and never in the chat lane, whose reader moves its offset by
   * the text it got back and would read the gap line, then the tail, again.
   */
  protected saysGaps(job: HostJob): boolean {
    return !!job.logTruncated && this.lane(job) !== "chat";
  }

  /**
   * The line a log reads where Bay's cap left out the middle of a run.
   */
  public static gapLine(bytes: number): string {
    const mb = (bytes / (1024 * 1024)).toFixed(1);
    return `[lore] ${mb} MB left out: past its cap, the log keeps a run's start and its latest part`;
  }

  /**
   * One stream of a job's log, whole.
   */
  public async text(
    jobId: string,
    stream: "stdout" | "stderr",
  ): Promise<string> {
    const log = await this.readLog(jobId);
    return log[stream];
  }

  /**
   * A project's jobs, newest first.
   */
  public async listFor(
    projectId: number,
    limit = 100,
    kind?: HostJobKind,
    endedSince?: string,
    options?: { excludeChat?: boolean; machineId?: string },
  ): Promise<HostJob[]> {
    const excludeChat = options?.excludeChat === true;
    const conditions: PgQueryWhere<typeof hostJobs.schema>[] = [
      { projectId: { eq: projectId } },
    ];
    // One machine's (#Q5277): a borrower's jobs on a machine it borrows.
    if (options?.machineId) {
      conditions.push({ machineId: { eq: options.machineId } });
    }
    if (kind) {
      conditions.push({ kind: { eq: kind } });
    }
    // In flight, or ended since then (#Q4817): what the header lists.
    if (endedSince) {
      conditions.push({
        or: [
          { status: { inArray: ["queued", "running"] } },
          { endedAt: { gte: endedSince } },
        ],
      });
    }
    // Hide warm/recent chat-session jobs from the header query (#Q4925) so
    // they do not consume its `limit` rows; keep NULL subjectType rows.
    if (excludeChat) {
      conditions.push({
        or: [
          { subjectType: { isNull: true } },
          { subjectType: { ne: "chat_session" } },
        ],
      });
    }
    const rows = await this.jobs.findMany({
      where: { and: conditions },
      orderBy: [{ column: "queuedAt", direction: "desc" }],
      limit,
    });
    if (!excludeChat) return rows;
    return rows.filter(
      (row) => row.subjectType !== "chat_session" && row.input.lane !== "chat",
    );
  }

  /**
   * A machine's jobs, newest first, whatever their project (#Q4524): what
   * its console lists.
   */
  public async listOn(machineId: string, limit = 100): Promise<HostJob[]> {
    return this.jobs.findMany({
      where: { machineId: { eq: machineId } },
      orderBy: [{ column: "queuedAt", direction: "desc" }],
      limit,
    });
  }

  public async getRow(jobId: string): Promise<HostJob> {
    const job = await this.jobs.findOne({ where: { id: { eq: jobId } } });
    if (!job) {
      throw new NotFoundError("No such job");
    }
    return job;
  }

  /**
   * Whether the chain of jobs that started this one already holds a job
   * of this kind: an agent's output never starts its own successor.
   */
  public async chainHolds(jobId: string, kind: HostJobKind): Promise<boolean> {
    let id: string | undefined = jobId;
    for (let hop = 0; id && hop < HostJobService.MAX_CHAIN; hop += 1) {
      const job: HostJob | undefined = await this.jobs.findOne({
        where: { id: { eq: id } },
      });
      if (!job) return false;
      if (job.kind === kind) return true;
      id = job.startedByJobId;
    }
    return id !== undefined;
  }

  /**
   * How long a finished job keeps its rendered prompt in `input.prompt`.
   */
  public static readonly PROMPT_KEEP_DAYS = 90;

  /**
   * Jobs one prune statement clears.
   */
  public static readonly PROMPT_PRUNE_BATCH = 50;

  /**
   * Jobs one daily pass clears at most; the rest waits for the next day.
   */
  public static readonly PROMPT_PRUNE_MAX = 500;

  /**
   * Clears the rendered prompt (`input.prompt`, 11 to 17 KB an agent job)
   * from every job that ended more than {@link PROMPT_KEEP_DAYS} ago (#Q4930).
   * Every other key of `input`, and every column (`prompt`, `promptHash`,
   * `args`, `result`), stays: the job page says the prompt was cleared, and
   * nothing that reruns or continues a job reads a finished one's
   * `input.prompt`. Returns how many jobs it cleared.
   *
   * One statement a batch, in the database, so a prompt never crosses the
   * wire, and a job already cleared is never selected again. `ended_at` is
   * ISO text on both dialects, so the cutoff is bound as ISO text (not as
   * epoch milliseconds on SQLite, which sort before any text and would clear
   * nothing).
   */
  public async prunePrompts(): Promise<number> {
    const cutoff = new Date(
      this.dateTime.nowMillis() - HostJobService.PROMPT_KEEP_DAYS * 86_400_000,
    ).toISOString();
    const pg = this.databaseProvider.dialect === "postgresql";
    let cleared = 0;
    while (cleared < HostJobService.PROMPT_PRUNE_MAX) {
      const batch = Math.min(
        HostJobService.PROMPT_PRUNE_BATCH,
        HostJobService.PROMPT_PRUNE_MAX - cleared,
      );
      const rows = await this.jobs.query(
        pg
          ? sql`UPDATE host_jobs SET input = input - 'prompt'
              WHERE id IN (
                SELECT id FROM host_jobs
                WHERE status IN ('succeeded', 'failed', 'cancelled', 'timed_out')
                  AND ended_at IS NOT NULL
                  AND ended_at < ${cutoff}
                  AND input ? 'prompt'
                LIMIT ${batch}
              )
              RETURNING id`
          : sql`UPDATE host_jobs SET input = json_remove(input, '$.prompt')
              WHERE id IN (
                SELECT id FROM host_jobs
                WHERE status IN ('succeeded', 'failed', 'cancelled', 'timed_out')
                  AND ended_at IS NOT NULL
                  AND ended_at < ${cutoff}
                  AND json_type(input, '$.prompt') IS NOT NULL
                LIMIT ${batch}
              )
              RETURNING id`,
        z.object({ id: z.string() }),
      );
      cleared += rows.length;
      if (rows.length < batch) break;
    }
    return cleared;
  }

  /**
   * Every host with a queued job, dispatched up to its free slots. What the
   * quarter-hour job runs, so nothing waits on an ack that was lost.
   */
  public async sweep(): Promise<void> {
    // A busy job whose host ended nothing Lore heard of in a while is
    // offered again: once per sweep at most, never in a loop.
    const stale = new Date(
      this.dateTime.nowMillis() - HostJobService.BUSY_WAIT_MS,
    ).toISOString();
    await this.jobs.updateMany(
      { status: { eq: "queued" }, busyAt: { lt: stale } },
      { busyAt: null },
    );
    const queued = await this.jobs.findMany({
      where: { status: { eq: "queued" } },
      columns: ["machineId"],
    });
    for (const machineId of new Set(queued.map((row) => row.machineId))) {
      if (machineId) await this.pump(machineId);
    }
    await this.bestEffort.run("end the jobs whose command ended", () =>
      this.reconcile(),
    );
    await this.bestEffort.run("end the jobs their machine lost", () =>
      this.endLost(),
    );
    await this.bestEffort.run("poke the jobs past their last step", () =>
      this.pokeOverruns(),
    );
  }

  /**
   * Pokes one job past its last step, unless it had that poke: looked for
   * among its host's messages since the step plus the hour, a window that
   * holds the poke whatever else the host was sent before. Answers whether
   * it sent one.
   */
  protected async pokeOverrun(
    job: HostJob,
    lastStepAt: string,
  ): Promise<boolean> {
    if (!job.machineId) return false;
    if (!this.pokeable(job, (await this.runnersOf(job.machineId))?.tools)) {
      return false;
    }
    const from = new Date(
      Date.parse(lastStepAt) + AgentJobPace.OVERRUN_MINUTES * 60_000,
    ).toISOString();
    const rows = await this.commandRows.findMany({
      where: {
        machineId: { eq: job.machineId },
        kind: { eq: "job-message" },
        createdAt: { gte: from },
      },
      // The poke is sent by the first sweep past the hour: oldest first.
      orderBy: { column: "createdAt", direction: "asc" },
      limit: 500,
    });
    const prefix = HostJobService.OVERRUN_POKE.slice(0, 40);
    if (
      rows.some(
        (row) =>
          row.payload.jobCommandId === job.commandId &&
          (row.payload.message ?? "").startsWith(prefix),
      )
    ) {
      return false;
    }
    await this.poke(job.id, HostJobService.OVERRUN_POKE);
    return true;
  }

  /**
   * The poke a job past its last step is sent, once (#Q4910). Its start is
   * how the sweep knows the job had it.
   */
  public static readonly OVERRUN_POKE =
    "Lore: every step of this run was done more than an hour ago, and the job still runs. If its work is finished, end the run now: write your summary and exit. If something is still under way (a CI run, a merge), finish it within your instructions' bounds, or file what is left as a quest and end.";

  /**
   * Pokes once each running agent job whose steps are all done and that
   * still runs {@link AgentJobPace.OVERRUN_MINUTES} after the last one
   * (#Q4910): a run that finished its quests and went on for hours was
   * seen by nobody, since it kept writing and never went idle. A job whose
   * agent takes no message is only flagged, on its page and in job_list.
   */
  public async pokeOverruns(): Promise<number> {
    if (!this.stepsPort.available) return 0;
    const running = await this.jobs.findMany({
      where: { status: { eq: "running" }, kind: { eq: "agent" } },
    });
    if (running.length === 0) return 0;
    const steps = await this.stepsOf(running);
    const now = this.dateTime.nowMillis();
    let poked = 0;
    for (const job of running) {
      const overrun = AgentJobPace.overrun({ steps: steps.get(job.id), now });
      if (!overrun) continue;
      // One job's failure (it ended meanwhile) never skips the others.
      const sent = await this.bestEffort.run("poke a job past its steps", () =>
        this.pokeOverrun(job, overrun.lastStepAt),
      );
      if (sent) poked++;
    }
    return poked;
  }

  /**
   * The job follows its command: the machine's pickup, then its end.
   */
  protected readonly onCommandProgressed = $hook({
    on: "machine:command:progressed",
    handler: async ({ command, killedBy, commit }) => {
      if (
        (HostJobService.STOPPING_KINDS as readonly string[]).includes(
          command.kind,
        )
      ) {
        if (command.status === "done" || command.status === "failed") {
          await this.resume(command.machineId);
        }
        return;
      }
      if (command.kind !== "job-run") return;
      const job = await this.jobOf(command);
      if (!job) {
        // The sweep ends such a job later (#Q5140); this line says why it
        // was not ended now (#Q5141).
        this.log.warn("A job-run command moved, and no job follows it", {
          commandId: command.id,
          machineId: command.machineId,
          status: command.status,
          step: command.step,
          jobId: command.payload.jobId,
        });
        return;
      }
      await this.follow(job, command, killedBy, commit);
    },
  });

  /**
   * The machine's Bay restarted or upgraded, or gave up doing so (#Q5290),
   * or a Bay said `hello` (#Q5313): what it acked busy meanwhile may start
   * now, and the queue it held back is offered. A hello is the new Bay of a
   * handoff, which a dispatch that raced the upgrade's command found frozen:
   * without it, that job waited the sweep's `BUSY_WAIT_MS` on an idle
   * machine. A hello after a mere reconnect offers a busy job once more, at
   * worst refused busy again: once per hello, never a loop.
   */
  public async resume(machineId: string): Promise<void> {
    await this.jobs.updateMany(
      {
        machineId: { eq: machineId },
        status: { eq: "queued" },
        busyAt: { isNotNull: true },
      },
      { busyAt: null },
    );
    await this.pump(machineId).catch((error) =>
      this.log.warn("The queue a Bay restart held back was not offered", {
        machineId,
        error,
      }),
    );
  }

  /**
   * Moves a job to where its `job-run` command is: started on `running`,
   * back to the queue on a busy refusal, ended on `done` or `failed`. What
   * an ack does, and what the sweep does for a job whose ack was lost.
   */
  protected async follow(
    job: HostJob,
    command: MachineCommand,
    killedBy?: "memory",
    commit?: string,
  ): Promise<void> {
    if (HOST_JOB_TERMINAL.includes(job.status)) return;
    if (command.status === "failed" && command.step === "busy") {
      // Not started yet, not failed (#Q4249): back to the queue, until a
      // job of this machine ends. Never a retry loop.
      await this.transition(job, {
        status: "queued",
        commandId: null,
        startedAt: null,
        busyAt: this.now(),
      });
      return;
    }
    if (
      command.status === "failed" &&
      command.step === "pulling" &&
      !job.reason?.startsWith(HostJobService.PULL_RETRY)
    ) {
      // The machine could not read the job's spec (#Q5204): nothing ran, so
      // it is not the job's failure. Back to the queue once, saying why;
      // a second refusal ends it.
      this.log.warn("A job's pull failed: queued again once", {
        jobId: job.id,
        commandId: command.id,
        reason: command.reason,
      });
      await this.transition(job, {
        status: "queued",
        commandId: null,
        startedAt: null,
        reason:
          `${HostJobService.PULL_RETRY} ${command.reason ?? "the machine could not read the job"}`.slice(
            0,
            2000,
          ),
      });
      if (job.machineId) {
        await this.pump(job.machineId).catch((error) =>
          this.log.warn("A job queued again was not offered", {
            jobId: job.id,
            error,
          }),
        );
      }
      return;
    }
    if (command.status === "running") {
      const patch: { startedAt?: string; commit?: string } = {};
      if (!job.startedAt) {
        // Still `running`, told again: a page shows when it started.
        patch.startedAt = this.now();
      }
      if (commit && job.commit !== commit) {
        patch.commit = commit;
      }
      if (patch.startedAt || patch.commit) {
        await this.transition(job, patch);
      }
      return;
    }
    if (command.status !== "done" && command.status !== "failed") return;
    if (command.step === HostJobService.STEP_LOST) {
      // Its machine lost it (#Q5216): failed, and continued once by its
      // prompt, unless a member had asked to stop it, whose cancel this
      // answers.
      const asked = await this.cancelAsked(job, command.id, command.createdAt);
      await this.end(job.id, {
        status: asked ? "cancelled" : "failed",
        reason:
          command.reason ?? `${HostJobService.LOST_PREFIX} its machine lost it`,
      });
      return;
    }
    // The outcome Bay uploaded before its terminal ack (#Q4968): what the
    // ack's step and reason cannot carry, the reply and the totals.
    const outcome = await this.outcomeOf(command.resultFileId);
    const jobOutcome = outcome?.status ?? command.step;
    const status =
      jobOutcome === "timed_out" || jobOutcome === "cancelled"
        ? jobOutcome
        : command.status === "done"
          ? "succeeded"
          : "failed";
    await this.end(job.id, {
      status,
      reason: command.reason ?? outcome?.reason,
      killedBy: killedBy ?? outcome?.killedBy,
      exitCode: outcome?.exitCode,
      commit: outcome?.commit,
      warning: outcome?.warning,
      result: outcome?.result,
      resultTruncated: outcome?.resultTruncated,
      totals: outcome?.totals,
    });
  }

  /**
   * Ends every running job whose `job-run` command already ended (#Q5140):
   * the ack that should have ended it was lost or crashed mid-handling, and
   * nothing else ever looks again, since the job's timeout rides on that very
   * command. Each is ended from its command's status, step and reason,
   * exactly as the ack would have. Answers how many it ended.
   */
  public async reconcile(): Promise<number> {
    const running = await this.jobs.findMany({
      where: { status: { eq: "running" }, commandId: { isNotNull: true } },
    });
    if (running.length === 0) return 0;
    const ended = await this.bound.collect(
      running.map((job) => job.commandId as string),
      (batch) =>
        this.commandRows.findMany({
          where: {
            id: { inArray: batch },
            status: { inArray: ["done", "failed"] },
          },
        }),
    );
    const byId = new Map(ended.map((command) => [command.id, command]));
    let count = 0;
    for (const job of running) {
      const command = job.commandId ? byId.get(job.commandId) : undefined;
      if (!command) continue;
      this.log.warn("A running job's command had already ended", {
        jobId: job.id,
        commandId: command.id,
        commandStatus: command.status,
        step: command.step,
      });
      const done = await this.bestEffort.run(
        "end a job its command ended",
        () => this.follow(job, command).then(() => true),
      );
      if (done) count++;
    }
    return count;
  }

  /**
   * How long a running job may send nothing before {@link endLost} asks its
   * machine's inventory whether it still runs it (#Q5211).
   */
  public static readonly SILENT_MS = 10 * 60_000;

  /**
   * Ends every running job its machine lost (#Q5211): nothing from it for
   * {@link SILENT_MS}, and an inventory the machine sent since that does
   * not list it among the jobs it runs. The backstop for a job whose end
   * never reached Lore (a Bay killed before it could report it), which
   * would otherwise read running until its timeout, hours later. Silence
   * alone ends nothing: an agent waiting on a long tool prints nothing for
   * as long, and its machine still lists it. Answers how many it ended.
   */
  public async endLost(): Promise<number> {
    const now = this.dateTime.nowMillis();
    const running = await this.jobs.findMany({
      where: { status: { eq: "running" }, commandId: { isNotNull: true } },
    });
    let count = 0;
    for (const job of running) {
      if (!job.machineId || !job.commandId) continue;
      const last = Date.parse(job.lastEventAt ?? job.startedAt ?? job.queuedAt);
      if (now - last < HostJobService.SILENT_MS) continue;
      const inventory = await this.inventories.findOne({
        where: { machineId: { eq: job.machineId } },
      });
      // No word from the machine since: offline, or not reconnected yet.
      if (!inventory || Date.parse(inventory.updatedAt) <= last) continue;
      // Only a list of what it runs says the job is not among them: a
      // machine whose runners part is off, or failed to report (no list),
      // says nothing either way.
      const runners = inventory.data?.runners as MachineRunners | undefined;
      if (!Array.isArray(runners?.running)) continue;
      if (runners.running.includes(job.commandId)) continue;
      const minutes = Math.round(HostJobService.SILENT_MS / 60_000);
      this.log.warn("A running job its machine no longer runs", {
        jobId: job.id,
        commandId: job.commandId,
        machineId: job.machineId,
        lastEventAt: job.lastEventAt,
      });
      // A member who asked to stop it gets a cancel, never a continuation
      // (#Q5216).
      const asked = await this.cancelAsked(
        job,
        job.commandId,
        job.startedAt ?? job.queuedAt,
      );
      const ended = await this.bestEffort.run(
        "end a job its machine lost",
        () =>
          this.end(job.id, {
            status: asked ? "cancelled" : "failed",
            reason: `${HostJobService.LOST_PREFIX} no event from the host for ${minutes} minutes, and its machine no longer runs it: it restarted, or lost the job before reporting its end`,
          }).then(() => true),
      );
      if (ended) count++;
    }
    return count;
  }

  /**
   * How the reason of a job its machine lost starts (#Q5211): Bay's report
   * of a job a restart killed, or {@link endLost}'s. A prompt's run that
   * ends so is continued once (#Q5216).
   */
  public static readonly LOST_PREFIX = "lost:";

  /** The step Bay acks a job it lost with (#Q5216). */
  public static readonly STEP_LOST = "lost";

  /**
   * Whether a member asked to cancel the job before its machine said it had
   * lost it (#Q5216): a `job-cancel` naming its command.
   */
  protected async cancelAsked(
    job: HostJob,
    commandId: string,
    since: string,
  ): Promise<boolean> {
    if (!job.machineId) return false;
    const cancels = await this.commandRows.findMany({
      where: {
        machineId: { eq: job.machineId },
        kind: { eq: "job-cancel" },
        createdAt: { gte: since },
      },
      // The latest first: a cancel is asked after the job started, and a
      // busy machine's older ones are the ones a cut would drop.
      orderBy: [{ column: "createdAt", direction: "desc" }],
      limit: 500,
    });
    return cancels.some((row) => row.payload.jobCommandId === commandId);
  }

  /**
   * The `outcome.json` a job-run command's answer holds (#Q4968), or nothing
   * when the machine uploaded none or it does not read as one: the job then
   * ends on its ack alone.
   */
  protected async outcomeOf(
    fileId?: string | null,
  ): Promise<MachineJobOutcome | undefined> {
    if (!fileId) return undefined;
    try {
      const file = await this.files.streamFile(fileId, {
        bucket: CoreBuckets.RESULT_BUCKET,
      });
      const parsed = machineJobOutcomeSchema.safeParse(
        JSON.parse(await file.text()),
      );
      return parsed.success ? parsed.data : undefined;
    } catch (error) {
      this.log.warn("A job's outcome could not be read", { fileId, error });
      return undefined;
    }
  }

  /**
   * The job a `job-run` command carries (#Q4432). By `commandId` first;
   * else by the job id in its payload, while the job is claimed and holds
   * no command yet: {@link pump} pushes the frame before it writes
   * `commandId`, and Bay acks `running` before it even pulls the spec, so
   * that ack could beat the write and find no job, which left the job with
   * no `startedAt`. A busy job back in the queue is `queued`, so a late ack
   * of the command it gave up never matches it.
   */
  protected async jobOf(command: {
    id: string;
    payload: { jobId?: string };
  }): Promise<HostJob | undefined> {
    const job = await this.jobs.findOne({
      where: { commandId: { eq: command.id } },
    });
    if (job || !command.payload.jobId) return job;
    const claimed = await this.jobs.findOne({
      where: { id: { eq: command.payload.jobId } },
    });
    return claimed && !claimed.commandId && claimed.status === "running"
      ? claimed
      : undefined;
  }

  /**
   * Writes a job's row and tells who reads it (#Q4760): every write of a
   * job's `status` (and of its `startedAt`) goes through here, so none can
   * forget the `job.changed` frame. `from` makes it a claim: the row is
   * written only while its status is one of those, and `on` only while it
   * names that machine. Answers whether it was.
   */
  protected async transition(
    job: Pick<
      HostJob,
      | "id"
      | "projectId"
      | "machineId"
      | "status"
      | "kind"
      | "input"
      | "startedBy"
      | "subjectType"
      | "subjectId"
      | "commandId"
    >,
    values: { [K in keyof HostJob]?: HostJob[K] | null },
    from?: HostJob["status"][],
    on?: { machineId: string },
  ): Promise<boolean> {
    const written = await this.jobs.updateMany(
      {
        id: { eq: job.id },
        ...(from ? { status: { inArray: from } } : {}),
        // Only while the row still names this machine (#Q5293).
        ...(on ? { machineId: { eq: on.machineId } } : {}),
      },
      values as Parameters<typeof this.jobs.updateMany>[1],
    );
    if (Array.isArray(written) ? written.length === 0 : !written) {
      return false;
    }
    if (values.status && values.status !== job.status) {
      this.log.info("Host job transition", {
        jobId: job.id,
        machineId: job.machineId,
        from: job.status,
        to: values.status,
        commandId: values.commandId ?? job.commandId ?? undefined,
        ...(typeof values.reason === "string"
          ? { reason: values.reason.slice(0, 400) }
          : {}),
      });
    }
    this.announce(job, values.status ?? job.status);
    return true;
  }

  /**
   * The `job.changed` frame (#Q4760), on the member feed of everyone who
   * lists the job: the members holding `machine:read` in its project, and those
   * holding it in its host's home project, whose console lists every job of
   * the machine. Ids and the status only, nothing a `readable: false` row
   * hides. Sent after the response, best effort: the pages also resync on
   * every reconnection, and keep a slow safety poll.
   */
  protected announce(
    job: Pick<
      HostJob,
      | "id"
      | "projectId"
      | "machineId"
      | "kind"
      | "input"
      | "startedBy"
      | "subjectType"
      | "subjectId"
    >,
    status: HostJob["status"],
  ): void {
    this.background.defer(async () => {
      try {
        const machine = job.machineId
          ? await this.machines.findOne({
              where: { id: { eq: job.machineId } },
            })
          : undefined;
        const recipients = new Set(
          await this.audience.holders(job.projectId, "machine:read"),
        );
        if (machine && machine.projectId !== job.projectId) {
          for (const id of await this.audience.holders(
            machine.projectId,
            "machine:read",
          )) {
            recipients.add(id);
          }
        }
        const isChat = job.kind === "agent" && job.input.lane === "chat";
        const allowed = isChat
          ? [...(await this.port.canReadJobForUsers(job, recipients))]
          : [...recipients];
        if (allowed.length === 0) return;
        await this.feed.emit(allowed, {
          kind: HOST_JOB_CHANGED,
          data: {
            projectId: job.projectId,
            machineId: job.machineId,
            jobId: job.id,
            status,
          },
        });
      } catch (error) {
        this.log.warn("A job.changed frame was not sent", {
          jobId: job.id,
          error,
        });
      }
    });
  }

  /**
   * Ends a job: the log to the bucket, the key revoked, the event, and the
   * host's next job.
   */
  protected async end(
    jobId: string,
    outcome: {
      status: "succeeded" | "failed" | "cancelled" | "timed_out";
      reason?: string;
      killedBy?: "memory";
      exitCode?: number;
      commit?: string;
      warning?: string;
      result?: string;
      resultTruncated?: boolean;
      totals?: HostJobTotals;
    },
  ): Promise<HostJob> {
    const job = await this.getRow(jobId);
    if (HOST_JOB_TERMINAL.includes(job.status)) {
      return job;
    }
    // A write job that exited 0 with its own work left (#Q5150) is not
    // reported succeeded: failed, with why, so it is continued.
    if (outcome.status === "succeeded") {
      const isAcp =
        job.kind === "agent" &&
        agentSpecOf(job.input.agent ?? HostJobService.DEFAULT_AGENT)
          ?.transcript === "acp";
      const errorBanner =
        isAcp && outcome.result
          ? AgentTranscript.acpErrorBanner(outcome.result)
          : undefined;
      if (errorBanner) {
        outcome = { ...outcome, status: "failed", reason: errorBanner };
      } else {
        const unfinished = await this.bestEffort.run(
          "read whether an ended job left its work unfinished",
          () => this.unfinished.reasonOf(job, this.stepsJobOf(job)),
        );
        if (unfinished) {
          outcome = { ...outcome, status: "failed", reason: unfinished };
        }
      }
    }
    // An agent stopped for want of credit (#Q5161, #Q5162) failed for its
    // account, not its work: its own reason, with what it left unfinished
    // for the resume once the account works again.
    if (outcome.status === "failed" && job.kind === "agent") {
      const said = AccountCreditService.reasonOf(outcome);
      if (said) {
        const left = await this.bestEffort.run(
          "read what a job stopped out of credit left unfinished",
          () => this.unfinished.reasonOf(job, this.stepsJobOf(job)),
        );
        outcome = {
          ...outcome,
          reason: AccountCreditService.reasonOf(outcome, left ?? undefined),
        };
      }
    }
    const startedAt = job.startedAt
      ? undefined
      : await this.startOf(job, outcome.status);
    const endedAt = this.now();
    const steps = await this.finalSteps(job, startedAt, endedAt);
    // A claim, never a plain write (#Q5140): the ack, the sweep's reconcile
    // and a cancel may each end the same job, and only the first archives
    // it, revokes its key and raises `host:job:ended`.
    const ending = await this.transition(
      job,
      {
        status: outcome.status,
        endedAt,
        ...(startedAt ? { startedAt } : {}),
        ...(steps ? { steps } : {}),
        ...(outcome.reason ? { reason: outcome.reason.slice(0, 2000) } : {}),
        ...(outcome.killedBy ? { killedBy: outcome.killedBy } : {}),
        ...(outcome.exitCode === undefined
          ? {}
          : { exitCode: outcome.exitCode }),
        ...(outcome.commit ? { commit: outcome.commit } : {}),
        ...(outcome.warning ? { warning: outcome.warning.slice(0, 2000) } : {}),
        // The agent's final reply (#Q4288), kept with the job (#Q4275).
        ...(outcome.result === undefined
          ? {}
          : {
              result: outcome.result.slice(0, 32_768),
              ...(outcome.resultTruncated ? { resultTruncated: true } : {}),
            }),
        // What the run cost, as its agent CLI said (#Q4293): null for a Bay
        // that sends none, so the job page reads the log instead.
        ...(outcome.totals?.turns === undefined
          ? {}
          : { turns: outcome.totals.turns }),
        ...(outcome.totals?.inputTokens === undefined
          ? {}
          : { inputTokens: outcome.totals.inputTokens }),
        ...(outcome.totals?.outputTokens === undefined
          ? {}
          : { outputTokens: outcome.totals.outputTokens }),
        ...(outcome.totals?.cacheReadTokens === undefined
          ? {}
          : { cacheReadTokens: outcome.totals.cacheReadTokens }),
        ...(outcome.totals?.cacheWriteTokens === undefined
          ? {}
          : { cacheWriteTokens: outcome.totals.cacheWriteTokens }),
        ...(outcome.totals?.costUsd === undefined
          ? {}
          : { costUsd: outcome.totals.costUsd }),
      },
      ["queued", "running"],
    );
    if (!ending) {
      return await this.getRow(job.id);
    }
    await this.archive(job);
    await this.port.revokeKey(job.id);
    const ended = await this.getRow(job.id);
    await this.alepha.events.emit("host:job:ended", {
      job: this.summary(ended),
      // What it cost and the quests it worked (#Q5135): Plan writes them to
      // its quests as usage entries.
      ...(outcome.totals ? { totals: outcome.totals } : {}),
      ...(steps ? { steps } : {}),
    });
    if (!job.machineId) return ended;
    // A job of this machine ended: what it acked busy may start now (#Q4249).
    await this.jobs.updateMany(
      {
        machineId: { eq: job.machineId },
        status: { eq: "queued" },
        busyAt: { isNotNull: true },
      },
      { busyAt: null },
    );
    await this.pump(job.machineId);
    return ended;
  }

  /**
   * How many of a prompt's last runs its usual duration is read from.
   */
  public static readonly USUAL_RUNS = 20;

  /**
   * Under this many runs, a job shows its elapsed time only.
   */
  public static readonly USUAL_MIN_RUNS = 5;

  /**
   * How long a running job's prompt usually takes (#Q4435, epic #E181),
   * for a job with no steps: the last {@link USUAL_RUNS} succeeded runs of
   * the same project, prompt name, prompt text (`promptHash`) and model, in
   * one query. A timed out run was cut, not finished, so it is left out. The
   * model is the one the run named (`input.model`): a run that named none
   * is compared with runs that named none. Nothing under
   * {@link USUAL_MIN_RUNS} runs, for a job with no hash, or once it ended.
   */
  public async usualOf(job: HostJob): Promise<HostJobUsual | undefined> {
    if (job.status !== "running" || !job.prompt || !job.promptHash) {
      return undefined;
    }
    const rows = await this.jobs.findMany({
      where: {
        projectId: { eq: job.projectId },
        prompt: { eq: job.prompt },
        promptHash: { eq: job.promptHash },
        status: { eq: "succeeded" },
        startedAt: { isNotNull: true },
        endedAt: { isNotNull: true },
      },
      columns: ["startedAt", "endedAt", "input"],
      orderBy: [{ column: "endedAt", direction: "desc" }],
      // Room for the runs of other models, read past in memory: the model
      // lives inside the `input` JSON.
      limit: HostJobService.USUAL_RUNS * 5,
    });
    const model = job.input.model ?? undefined;
    const seconds = rows
      .filter((row) => (row.input.model ?? undefined) === model)
      .slice(0, HostJobService.USUAL_RUNS)
      .map(
        (row) =>
          (Date.parse(row.endedAt ?? "") - Date.parse(row.startedAt ?? "")) /
          1000,
      )
      .filter((it) => Number.isFinite(it) && it >= 0)
      .sort((a, b) => a - b);
    if (seconds.length < HostJobService.USUAL_MIN_RUNS) return undefined;
    // Nearest rank: the smallest duration at or above the share asked.
    const rank = (share: number) =>
      Math.round(
        seconds[
          Math.min(
            seconds.length - 1,
            Math.max(0, Math.ceil(share * seconds.length) - 1),
          )
        ] ?? 0,
      );
    return {
      runs: seconds.length,
      low: rank(0.25),
      high: rank(0.75),
      p90: rank(0.9),
    };
  }

  /**
   * The steps an agent job ends with (#Q4433), read once here and kept on
   * the row, so its count stays what it was when it ended (the review of
   * epic #E181). Best effort: a failed read leaves the job to the live
   * count rather than failing its end.
   */
  protected async finalSteps(
    job: HostJob,
    startedAt: string | undefined,
    endedAt: string,
  ) {
    if (job.kind !== "agent" || !this.stepsPort.available) return undefined;
    const read = await this.bestEffort.run("read an ended job's steps", () =>
      this.stepsPort.read([
        {
          ...this.stepsJobOf(job),
          ...(startedAt ? { startedAt } : {}),
          endedAt,
        },
      ]),
    );
    return read?.get(job.id);
  }

  /**
   * What the steps port is told of a job.
   */
  public stepsJobOf(job: HostJob): AgentJobStepsJob {
    return {
      id: job.id,
      projectId: job.projectId,
      queuedAt: job.queuedAt,
      ...(job.prompt ? { prompt: job.prompt } : {}),
      ...(job.args ? { args: job.args } : {}),
      ...(job.startedAt ? { startedAt: job.startedAt } : {}),
      ...(job.endedAt ? { endedAt: job.endedAt } : {}),
    };
  }

  /**
   * The steps of a list of jobs, by id (#Q4433): an ended job's from its
   * row, a running one's read live through the port, in bounded batches.
   */
  public async stepsOf(
    rows: HostJob[],
  ): Promise<Map<string, AgentJobStepsValue>> {
    const out = new Map<string, AgentJobStepsValue>();
    const live: HostJob[] = [];
    for (const row of rows) {
      if (row.kind !== "agent") continue;
      if (row.steps) out.set(row.id, row.steps);
      // Only a running job is read live: an ended one has its count on its
      // row, or had none to keep (a triage, a review, a job from before the
      // snapshot), and reading those again would grow with the project.
      else if (row.status === "running") live.push(row);
    }
    for (const batch of this.bound.chunk(live)) {
      const read = await this.stepsPort.read(
        batch.map((row) => this.stepsJobOf(row)),
      );
      for (const [id, steps] of read) out.set(id, steps);
    }
    return out;
  }

  /**
   * When a job that ends with no `startedAt` started (#Q4432). The usual
   * cause, a `running` ack that beat the job's `commandId`, is closed in
   * {@link jobOf}. What remains: Bay sends that ack once, fire and forget
   * (a failed send is a debug line), while its terminal ack is kept in its
   * outcomes and replayed on the next connection, so a socket down at the
   * pickup, or a redelivery to a Bay already running the job (which acks
   * nothing until the end), still ends a job with no start. So, in this
   * order: the command's `runningAt`, else its `sentAt` (the frame went to
   * the host), else, for a job its host says ran (succeeded or timed out),
   * its `queuedAt`. A job that never ran (cancelled while queued, refused
   * at dispatch: no command, or one never sent) keeps none. The migration
   * `20261126233657_job_started_at_backfill` applies the same order to the
   * jobs that ended before this.
   */
  protected async startOf(
    job: HostJob,
    status: "succeeded" | "failed" | "cancelled" | "timed_out",
  ): Promise<string | undefined> {
    // A job ending from the queue never ran, whatever command it once held.
    if (job.status === "queued") return undefined;
    const command = job.commandId
      ? await this.commandRows.findOne({
          where: { id: { eq: job.commandId } },
        })
      : undefined;
    const ran = status === "succeeded" || status === "timed_out";
    return (
      command?.runningAt ?? command?.sentAt ?? (ran ? job.queuedAt : undefined)
    );
  }

  /**
   * Writes the whole log to the bucket, gzipped (#Q4559), and drops its
   * rows. `logBytes` stays the size of the text, not of the stored file.
   */
  protected async archive(job: HostJob): Promise<void> {
    const jobId = job.id;
    const gaps = this.saysGaps(job);
    const out = await this.readStream(jobId, "stdout", 0, {
      gaps,
      yield: true,
    });
    const err = await this.readStream(jobId, "stderr", 0, {
      gaps,
      yield: true,
    });
    await this.reportTranscript(job, out.text);
    try {
      const bytes = await this.gzipArchive({
        stdout: out.text,
        stderr: err.text,
      });
      const stored = await this.files.uploadFile(
        new File([bytes], `job-${jobId}.json.gz`, { type: "application/gzip" }),
        {
          bucket: CoreBuckets.JOB_LOG_BUCKET,
          expirationDate: new Date(
            this.dateTime.nowMillis() +
              HostJobService.LOG_TTL_DAYS * 86_400_000,
          ).toISOString(),
        },
      );
      await this.jobs.updateById(jobId, {
        logFileId: stored.id,
        logBytes: out.bytes + err.bytes,
      });
      await this.logs.deleteMany({ jobId: { eq: jobId } });
    } catch (error) {
      // The rows stay: the page reads them as before.
      this.log.warn("A job's log could not be stored in the bucket", {
        jobId,
        error,
      });
    }
  }

  /**
   * The lines of an ended agent job's log its transcript does not read
   * (#Q4296), logged at error level so the sigil files them in Errors: the
   * page leaves them out, and this is how a format the parser lacks gets
   * noticed. Once per job and kind, here at its end rather than on each
   * render or poll; the message names the kind only, so one kind is one
   * error, and the data carries the job and a short sample, never the line.
   */
  protected async reportTranscript(
    job: HostJob,
    stdout: string,
  ): Promise<void> {
    if (job.kind !== "agent") return;
    const agent = (job.input as { agent?: string } | undefined)?.agent;
    const unknown = await AgentTranscript.unknownIn(stdout, agent, {
      yieldEveryBytes: HostJobService.YIELD_BUDGET_BYTES,
      yield: () => this.yieldLoop(),
    });
    for (const miss of unknown) {
      this.log.error(`Agent transcript row not supported: ${miss.kind}`, {
        jobId: job.id,
        agent: agent ?? HostJobService.DEFAULT_AGENT,
        kind: miss.kind,
        count: miss.count,
        sample: miss.sample,
      });
    }
  }

  protected async stored(
    job: HostJob,
  ): Promise<{ stdout: string; stderr: string }> {
    try {
      const file = await this.files.streamFile(job.logFileId as string, {
        bucket: CoreBuckets.JOB_LOG_BUCKET,
      });
      const parsed = JSON.parse(await this.unzip(await file.arrayBuffer())) as {
        stdout?: string;
        stderr?: string;
      };
      return { stdout: parsed.stdout ?? "", stderr: parsed.stderr ?? "" };
    } catch {
      return { stdout: "", stderr: "" };
    }
  }

  /**
   * Serializes `{ stdout, stderr }` in chunks so escaping a multi-MB log does
   * not block the event loop (#Q5373), then gzips the chunks directly.
   */
  protected async gzipArchive(whole: {
    stdout: string;
    stderr: string;
  }): Promise<ArrayBuffer> {
    const parts: string[] = ['{"stdout":"'];
    await this.appendJsonString(parts, whole.stdout);
    parts.push('","stderr":"');
    await this.appendJsonString(parts, whole.stderr);
    parts.push('"}');
    return await this.gzip(parts);
  }

  protected async appendJsonString(
    parts: string[],
    text: string,
  ): Promise<void> {
    const chunkSize = HostJobService.YIELD_BUDGET_BYTES;
    let pos = 0;
    while (pos < text.length) {
      let end = Math.min(pos + chunkSize, text.length);
      while (end < text.length) {
        const last = text.charCodeAt(end - 1);
        if (last >= 0xd800 && last <= 0xdbff) {
          end += 1;
        } else {
          break;
        }
      }
      parts.push(JSON.stringify(text.slice(pos, end)).slice(1, -1));
      pos = end;
      if (pos < text.length) {
        await this.yieldLoop();
      }
    }
  }

  protected yieldLoop(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, 0));
  }

  /**
   * Gzips a log for the bucket, through the web `CompressionStream` so it
   * runs the same on Node and on Workers.
   */
  protected async gzip(text: string | string[]): Promise<ArrayBuffer> {
    const stream = new Blob(Array.isArray(text) ? text : [text])
      .stream()
      .pipeThrough(new CompressionStream("gzip"));
    return await new Response(stream).arrayBuffer();
  }

  /**
   * The text of a stored log: gunzipped when it starts with gzip's magic
   * bytes, as every log stored since #Q4559 does, and read as it is when
   * it does not, as a log stored before is plain JSON.
   */
  protected async unzip(bytes: ArrayBuffer): Promise<string> {
    const head = new Uint8Array(bytes, 0, Math.min(2, bytes.byteLength));
    if (head[0] !== 0x1f || head[1] !== 0x8b) {
      return HostJobService.DECODER.decode(bytes);
    }
    const stream = new Blob([bytes as BlobPart])
      .stream()
      .pipeThrough(new DecompressionStream("gzip"));
    return await new Response(stream).text();
  }

  protected tail(text: string, after: number): string {
    const encoded = HostJobService.ENCODER.encode(text);
    return HostJobService.DECODER.decode(encoded.subarray(after));
  }

  /**
   * Slices `text` from UTF-8 byte offset `after`, capped at `maxBytes` along
   * a clean UTF-8 (and preferably newline) boundary (#Q5494).
   */
  protected sliceUtf8(
    text: string,
    after: number,
    maxBytes?: number,
  ): { text: string; next: number; bytes: number; more: boolean } {
    const encoded = HostJobService.ENCODER.encode(text);
    const total = encoded.byteLength;
    const start = Math.min(Math.max(0, after), total);
    if (start >= total) {
      return { text: "", next: total, bytes: 0, more: false };
    }
    if (maxBytes === undefined || total - start <= maxBytes) {
      const sub = encoded.subarray(start);
      return {
        text: HostJobService.DECODER.decode(sub),
        next: total,
        bytes: sub.byteLength,
        more: false,
      };
    }
    const end = this.cutUtf8Boundary(encoded, start, start + maxBytes, total);
    const sub = encoded.subarray(start, end);
    return {
      text: HostJobService.DECODER.decode(sub),
      next: end,
      bytes: sub.byteLength,
      more: end < total,
    };
  }

  /**
   * Picks a cut offset in `(start, total]` at or before `target` that never
   * splits a multi-byte UTF-8 sequence, preferring a newline boundary when
   * one exists within `[start, end)`. Always advances at least one full code
   * point past `start` so callers cannot stall.
   */
  protected cutUtf8Boundary(
    encoded: Uint8Array,
    start: number,
    target: number,
    total: number,
  ): number {
    let end = Math.min(target, total);
    while (end > start && (encoded[end]! & 0xc0) === 0x80) {
      end -= 1;
    }
    if (end === start && start < total) {
      end = start + 1;
      while (end < total && (encoded[end]! & 0xc0) === 0x80) {
        end += 1;
      }
      return end;
    }
    for (let i = end - 1; i >= start; i -= 1) {
      if (encoded[i] === 0x0a) {
        return i + 1;
      }
    }
    return end;
  }

  protected bytes(text: string): number {
    return HostJobService.ENCODER.encode(text).byteLength;
  }

  public summary(job: HostJob): HostJobSummary {
    return {
      id: job.id,
      projectId: job.projectId,
      machineId: job.machineId,
      kind: job.kind,
      status: job.status,
      startedBy: job.startedBy,
      startedByJobId: job.startedByJobId,
      subjectType: job.subjectType,
      subjectId: job.subjectId,
      reason: job.reason,
      exitCode: job.exitCode,
      commit: job.commit,
      warning: job.warning,
      queuedAt: job.queuedAt,
      startedAt: job.startedAt,
      endedAt: job.endedAt,
      input: job.input,
      ...(job.prompt ? { prompt: job.prompt } : {}),
      ...(job.args ? { args: job.args } : {}),
      ...(job.cause ? { cause: job.cause } : {}),
      ...(job.result === undefined || job.result === null
        ? {}
        : { result: job.result }),
      ...(job.resultTruncated ? { resultTruncated: true } : {}),
    };
  }

  protected now(): string {
    return new Date(this.dateTime.nowMillis()).toISOString();
  }
}
