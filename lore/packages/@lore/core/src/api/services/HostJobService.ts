import { $hook, $inject, Alepha } from "alepha";
import { FileService } from "alepha/api/files";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";

import {
  type MachineJobOutcome,
  machineJobOutcomeSchema,
} from "../../machine/schemas/machineFrameSchemas.ts";
import { type HostJob, hostJobs } from "../entities/hostJobs.ts";
import {
  type MachineCommand,
  machineCommands,
} from "../entities/machineCommands.ts";
import { machineInventories } from "../entities/machineInventories.ts";
import { type Machine, machines } from "../entities/machines.ts";
import { AgentJobPace } from "../schemas/AgentJobPace.ts";
import type { AgentJobStepsValue } from "../schemas/agentJobStepsSchema.ts";
import { agentSpecOf } from "../schemas/agentRegistry.ts";
import { AgentTranscript } from "../schemas/AgentTranscript.ts";
import { HOST_COMMAND_STEP_WITHDRAWN } from "../schemas/hostCommandValues.ts";
import type { HostJobTool } from "../schemas/hostInventoryJobsSchema.ts";
import type { HostJobInputRow } from "../schemas/hostJobInputSchema.ts";
import type { HostJobUsual } from "../schemas/hostJobUsualSchema.ts";
import {
  HOST_JOB_LOST_PREFIX,
  HOST_JOB_TERMINAL,
  type HostJobKind,
  type HostJobStatus,
} from "../schemas/hostJobValues.ts";
import type { HostLogFrame } from "../schemas/hostLogFrameSchema.ts";
import { AccountCreditService } from "./AccountCreditService.ts";
import { AgentJobSteps, type AgentJobStepsJob } from "./AgentJobSteps.ts";
import { BestEffort } from "./BestEffort.ts";
import type { CodeForgeGitToken } from "./CodeForgeRegistry.ts";
import { CoreBuckets } from "./CoreBuckets.ts";
import { HostJobLogService, type HostLogJob } from "./HostJobLogService.ts";
import { HostJobPokeService } from "./HostJobPokeService.ts";
import {
  type HostJobCancelOptions,
  type HostJobEndOutcome,
  type HostJobPumpOptions,
  HostJobQueueService,
} from "./HostJobQueueService.ts";
import {
  HostJobs,
  type HostJobRequest,
  type HostJobSummary,
} from "./HostJobs.ts";
import { HostJobSpecService } from "./HostJobSpecService.ts";
import {
  HostJobStateService,
  type MachineRunners,
} from "./HostJobStateService.ts";
import { MachineConsoleService } from "./MachineConsoleService.ts";
import { UnfinishedJobCheck } from "./UnfinishedJobCheck.ts";

export type { HostLogJob, MachineRunners };

/**
 * The host job queue (#Q3984, decomposed in #Q5470): one row per run in
 * `host_jobs`, carried to the machine as a `job-run` host command, its log
 * kept as it streams.
 *
 * Registered on core's `HostJobs` port at construction, and delegates spec,
 * log/archive, state, poke, and lane queue concerns to an acyclic DAG of
 * focused services while owning command progression, reconciliation, lost-job
 * detection, overrun pokes, and terminal lifecycle (`end`).
 */
export class HostJobService {
  /**
   * How long a job's log is kept in the bucket.
   */
  public static readonly LOG_TTL_DAYS = HostJobLogService.LOG_TTL_DAYS;

  /**
   * How far the chain guard walks `startedByJobId`.
   */
  public static readonly MAX_CHAIN = HostJobStateService.MAX_CHAIN;

  /**
   * How many of a subject's jobs `ofSubject` answers, the newest first.
   */
  public static readonly SUBJECT_JOBS = HostJobStateService.SUBJECT_JOBS;

  /**
   * The commands that stop the machine's Bay (#Q5290).
   */
  public static readonly STOPPING_KINDS = HostJobQueueService.STOPPING_KINDS;

  /**
   * How long a job acked busy waits for one of its host's jobs to end
   * before the sweep offers it again.
   */
  public static readonly BUSY_WAIT_MS = 15 * 60_000;

  /**
   * How a job sent back to the queue after its pull failed starts its
   * reason (#Q5204): read again, it is never sent back twice.
   */
  public static readonly PULL_RETRY = "Queued again, its first pull failed:";

  /**
   * What a `job-run` command gets beyond its job's own time before the
   * sweep fails it (#Q4718).
   */
  public static readonly RUN_MARGIN_SECONDS =
    HostJobQueueService.RUN_MARGIN_SECONDS;

  /**
   * How often a running job's `lastEventAt` is written (#Q4718).
   */
  public static readonly LAST_EVENT_EVERY_MS =
    HostJobLogService.LAST_EVENT_EVERY_MS;

  /**
   * What a job with no agent account says on a host that needs one.
   */
  public static readonly NO_AGENT_ACCOUNT = HostJobSpecService.NO_AGENT_ACCOUNT;

  /**
   * The agent CLI of a job that names none.
   */
  public static readonly DEFAULT_AGENT = HostJobSpecService.DEFAULT_AGENT;

  /**
   * The workspace of an agent job that names none.
   */
  public static readonly DEFAULT_WORKSPACE =
    HostJobSpecService.DEFAULT_WORKSPACE;

  /**
   * How much of a stream's tail, past Bay's cap, Lore keeps (#Q4910).
   */
  public static readonly TAIL_KEEP_BYTES = HostJobLogService.TAIL_KEEP_BYTES;

  /**
   * How far a tail moves between two trims.
   */
  public static readonly TAIL_TRIM_EVERY = HostJobLogService.TAIL_TRIM_EVERY;

  /**
   * How many jobs one socket remembers (`appendLog`'s `known`).
   */
  public static readonly KNOWN_JOBS = HostJobLogService.KNOWN_JOBS;

  /**
   * Rows per page when reading a job's `host_job_logs` (#Q5371).
   */
  public static readonly LOG_PAGE_SIZE = HostJobLogService.LOG_PAGE_SIZE;

  /**
   * How many of a running job's last log frames a tail read loads (#Q4514).
   */
  public static readonly TAIL_FRAMES = HostJobLogService.TAIL_FRAMES;

  /**
   * How long a finished job keeps its rendered prompt in `input.prompt`.
   */
  public static readonly PROMPT_KEEP_DAYS =
    HostJobStateService.PROMPT_KEEP_DAYS;

  /**
   * Jobs one prune statement clears.
   */
  public static readonly PROMPT_PRUNE_BATCH =
    HostJobStateService.PROMPT_PRUNE_BATCH;

  /**
   * Jobs one daily pass clears at most; the rest waits for the next day.
   */
  public static readonly PROMPT_PRUNE_MAX =
    HostJobStateService.PROMPT_PRUNE_MAX;

  /**
   * The poke a job past its last step is sent, once (#Q4910).
   */
  public static readonly OVERRUN_POKE =
    "Lore: every step of this run was done more than an hour ago, and the job still runs. If its work is finished, end the run now: write your summary and exit. If something is still under way (a CI run, a merge), finish it within your instructions' bounds, or file what is left as a quest and end.";

  /**
   * How long a running job may send nothing before {@link endLost} asks its
   * machine's inventory whether it still runs it (#Q5211).
   */
  public static readonly SILENT_MS = 10 * 60_000;

  /**
   * How the reason of a job its machine lost starts (#Q5211).
   */
  public static readonly LOST_PREFIX = HOST_JOB_LOST_PREFIX;

  /**
   * The step Bay acks a job it lost with (#Q5216).
   */
  public static readonly STEP_LOST = "lost";

  /**
   * How many of a prompt's last runs its usual duration is read from.
   */
  public static readonly USUAL_RUNS = HostJobStateService.USUAL_RUNS;

  /**
   * Under this many runs, a job shows its elapsed time only.
   */
  public static readonly USUAL_MIN_RUNS = HostJobStateService.USUAL_MIN_RUNS;

  /**
   * Maximum raw UTF-8 bytes returned by one HTTP `getJobLog` response
   * (#Q5494): keeps JSON-encoded payloads comfortably under the 5 MB
   * `response.too-large` runtime rule even for heavily escaped transcripts.
   */
  public static readonly READ_LOG_MAX_BYTES =
    HostJobLogService.READ_LOG_MAX_BYTES;

  protected readonly log = $logger();
  protected readonly jobs = $repository(hostJobs);
  protected readonly machines = $repository(machines);
  protected readonly commandRows = $repository(machineCommands);
  protected readonly inventories = $repository(machineInventories);
  protected readonly files = $inject(FileService);
  protected readonly port = $inject(HostJobs);
  protected readonly stepsPort = $inject(AgentJobSteps);
  protected readonly unfinished = $inject(UnfinishedJobCheck);
  protected readonly bestEffort = $inject(BestEffort);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly alepha = $inject(Alepha);

  protected readonly state = $inject(HostJobStateService);
  protected readonly specService = $inject(HostJobSpecService);
  protected readonly logService = $inject(HostJobLogService);
  protected readonly pokeService = $inject(HostJobPokeService);
  protected readonly queueService = $inject(HostJobQueueService);

  constructor() {
    this.queueService.registerEnd((jobId, outcome) => this.end(jobId, outcome));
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
      ofSubject: async (projectId, subjectType, subjectId, limit) => {
        const rows = await this.jobs.findMany({
          where: {
            projectId: { eq: projectId },
            subjectType: { eq: subjectType },
            subjectId: { eq: subjectId },
          },
          orderBy: [{ column: "queuedAt", direction: "desc" }],
          limit: limit ?? HostJobService.SUBJECT_JOBS,
        });
        return rows.map((job) => this.summary(job));
      },
      cancel: async (id, by) => this.summary(await this.cancel(id, by)),
      chainHolds: (id, kind) => this.chainHolds(id, kind),
      removeWorkspaces: (projectId, workspace) =>
        this.removeWorkspaces(projectId, workspace),
      resume: (machineId) => this.resume(machineId),
    });
  }

  /**
   * Whether the end of `job` may be what an upgrade of its machine waits for
   * (#Q5687, #Q6580): a write job for one somebody asked for, any for an
   * automatic one. A child ends under a parent that still runs.
   */
  protected static freesMachine(job: HostJob): boolean {
    return HostJobService.laneOf(job) === "write" || !job.parentJobId;
  }

  /**
   * {@link lane}, for a reader with no queue at hand.
   */
  public static laneOf(
    job: Pick<HostJob, "kind" | "input">,
  ): "read" | "write" | "chat" {
    return HostJobStateService.laneOf(job);
  }

  /**
   * The line a log reads where Bay's cap left out the middle of a run.
   */
  public static gapLine(bytes: number): string {
    return HostJobLogService.gapLine(bytes);
  }

  public assertRuns(
    machine: Machine,
    projectId: number,
  ): Promise<MachineRunners> {
    return this.queueService.assertRuns(machine, projectId);
  }

  public runnersOf(machineId: string): Promise<MachineRunners | undefined> {
    return this.state.runnersOf(machineId);
  }

  public start(request: HostJobRequest): Promise<HostJobSummary> {
    return this.queueService.start(request);
  }

  public lane(job: Pick<HostJob, "kind" | "input">): "read" | "write" | "chat" {
    return this.state.lane(job);
  }

  public pump(machineId: string, loaded?: HostJobPumpOptions): Promise<void> {
    return this.queueService.pump(machineId, loaded);
  }

  public spec(job: HostJob, origin: string): Promise<Record<string, unknown>> {
    return this.specService.spec(job, origin);
  }

  public renewGitToken(job: HostJob): Promise<CodeForgeGitToken | undefined> {
    return this.specService.renewGitToken(job);
  }

  public projectDirName(projectId: number): Promise<string> {
    return this.specService.projectDirName(projectId);
  }

  public removeWorkspaces(
    projectId: number,
    workspace?: string,
  ): Promise<number> {
    return this.queueService.removeWorkspaces(projectId, workspace);
  }

  public cancel(
    jobId: string,
    by?: string,
    options?: HostJobCancelOptions,
  ): Promise<HostJob> {
    return this.queueService.cancel(jobId, by, options);
  }

  public move(jobId: string, machineId: string): Promise<HostJob> {
    return this.queueService.move(jobId, machineId);
  }

  public frozenAt(projectId: number): Promise<string | undefined> {
    return this.queueService.frozenAt(projectId);
  }

  public freeze(
    projectId: number,
    frozen: boolean,
    by?: string,
  ): Promise<{ frozenAt?: string; cancelled: number }> {
    return this.queueService.freeze(projectId, frozen, by);
  }

  public resume(machineId: string): Promise<void> {
    return this.queueService.resume(machineId);
  }

  public pokeable(job: HostJob, tools?: HostJobTool[]): boolean {
    return this.pokeService.pokeable(job, tools);
  }

  public sendChatMessage(
    jobId: string,
    message: string,
    by?: string,
  ): Promise<string> {
    return this.pokeService.sendChatMessage(jobId, message, by);
  }

  public poke(jobId: string, message: string, by?: string): Promise<HostJob> {
    return this.pokeService.poke(jobId, message, by);
  }

  public pokesOf(job: HostJob): Promise<
    Array<{
      at: string;
      by?: string;
      message: string;
      status: string;
      reason?: string;
    }>
  > {
    return this.pokeService.pokesOf(job);
  }

  public appendLog(
    machine: Pick<Machine, "id">,
    frame: HostLogFrame,
    known?: Map<string, HostLogJob>,
  ): Promise<void> {
    return this.logService.appendLog(machine, frame, known);
  }

  public modelOf(job: HostJob): Promise<string | undefined> {
    return this.logService.modelOf(job);
  }

  public readLog(
    jobId: string,
    after: { stdout?: number; stderr?: number } = {},
    options: { maxBytes?: number } = {},
  ): Promise<{
    stdout: string;
    stderr: string;
    next: { stdout: number; stderr: number };
    more: boolean;
  }> {
    return this.logService.readLog(jobId, after, options);
  }

  public readTail(
    jobId: string,
    bytes: number,
  ): Promise<{
    stdout: string;
    stderr: string;
    next: { stdout: number; stderr: number };
    start: number;
  }> {
    return this.logService.readTail(jobId, bytes);
  }

  public text(jobId: string, stream: "stdout" | "stderr"): Promise<string> {
    return this.logService.text(jobId, stream);
  }

  public listFor(
    projectId: number,
    limit = 100,
    kind?: HostJobKind,
    endedSince?: string,
    options?: {
      excludeChat?: boolean;
      machineId?: string;
      status?: HostJobStatus;
      ids?: string[];
      brief?: boolean;
    },
  ): Promise<HostJob[]> {
    return this.state.listFor(projectId, limit, kind, endedSince, options);
  }

  public inputsWithoutPrompt(
    ids: string[],
  ): Promise<Map<string, HostJobInputRow>> {
    return this.state.inputsWithoutPrompt(ids);
  }

  public listOn(machineId: string, limit = 100): Promise<HostJob[]> {
    return this.state.listOn(machineId, limit);
  }

  public getRow(jobId: string): Promise<HostJob> {
    return this.state.getRow(jobId);
  }

  public chainHolds(jobId: string, kind: HostJobKind): Promise<boolean> {
    return this.state.chainHolds(jobId, kind);
  }

  public prunePrompts(): Promise<number> {
    return this.state.prunePrompts();
  }

  public usualOf(job: HostJob): Promise<HostJobUsual | undefined> {
    return this.state.usualOf(job);
  }

  public stepsJobOf(job: HostJob): AgentJobStepsJob {
    return this.state.stepsJobOf(job);
  }

  public stepsOf(rows: HostJob[]): Promise<Map<string, AgentJobStepsValue>> {
    return this.state.stepsOf(rows);
  }

  public summary(job: HostJob): HostJobSummary {
    return this.state.summary(job);
  }

  /**
   * Every host with a queued job, dispatched up to its free slots. What the
   * quarter-hour job runs, so nothing waits on an ack that was lost.
   */
  public async sweep(): Promise<void> {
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
    // The shared queue (#E274), to every machine that may take from it.
    await this.offerQuietly();
    // The job's own work, not what follows a write: cancelling the job stops
    // it, and the next tick does the rest (#Q6942).
    const cancellable = { cancellable: true };
    await this.bestEffort.run(
      "end the jobs whose command ended",
      () => this.reconcile(),
      cancellable,
    );
    await this.bestEffort.run(
      "end the jobs their machine lost",
      () => this.endLost(),
      cancellable,
    );
    await this.bestEffort.run(
      "poke the jobs past their last step",
      () => this.pokeOverruns(),
      cancellable,
    );
    await this.bestEffort.run(
      "flush pending Bay upgrades",
      async () => {
        const pending = await this.machines.findMany({
          where: { pendingUpgradeVersion: { isNotNull: true } },
          columns: ["id"],
        });
        if (pending.length === 0) return;
        const consoleService = this.alepha.inject(MachineConsoleService);
        for (const row of pending) {
          this.alepha.context.signal.throwIfAborted();
          await this.bestEffort.run("flush pending Bay upgrade", () =>
            consoleService.tryFlushPendingUpgrade(row.id),
          );
        }
      },
      cancellable,
    );
  }

  /**
   * Pokes one job past its last step, unless it had that poke.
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
   * Pokes once each running agent job whose steps are all done and that
   * still runs {@link AgentJobPace.OVERRUN_MINUTES} after the last one
   * (#Q4910).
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
      this.alepha.context.signal.throwIfAborted();
      const sent = await this.bestEffort.run("poke a job past its steps", () =>
        this.pokeOverrun(job, overrun.lastStepAt),
      );
      if (sent) poked++;
    }
    return poked;
  }

  /**
   * When a machine with a pending upgrade reconnects, flush the upgrade once
   * running write jobs are at 0 (#Q5687).
   */
  protected readonly onMachineHello = $hook({
    on: "machine:hello",
    handler: async ({ machineId }) => {
      await this.alepha
        .inject(MachineConsoleService)
        .tryFlushPendingUpgrade(machineId)
        .catch((error) =>
          this.log.warn("Could not flush pending Bay upgrade on hello", {
            machineId,
            error: error instanceof Error ? error.message : String(error),
          }),
        );
    },
  });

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
          await this.alepha.events
            .emit("machine:inventory", { machineId: command.machineId })
            .catch(() => {});
        }
        return;
      }
      if (command.kind !== "job-run") return;
      const job = await this.jobOf(command);
      if (!job) {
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
   * Moves a job to where its `job-run` command is: started on `running`,
   * back to the queue on a busy refusal, ended on `done` or `failed`.
   */
  protected async follow(
    job: HostJob,
    command: MachineCommand,
    killedBy?: "memory",
    commit?: string,
  ): Promise<void> {
    if (HOST_JOB_TERMINAL.includes(job.status)) return;
    if (command.status === "failed" && command.step === "busy") {
      // A job of the shared queue goes back to it, not offered again to
      // this machine before one of its jobs ends (#E274).
      const moved = job.shared
        ? await this.queueService.unbind(job, {
            busyOn: job.machineId ?? undefined,
          })
        : await this.state.transition(job, {
            status: "queued",
            commandId: null,
            startedAt: null,
            busyAt: this.state.now(),
          });
      if (moved) {
        if (job.machineId && HostJobService.freesMachine(job)) {
          await this.alepha
            .inject(MachineConsoleService)
            .jobEnded(job.machineId)
            .catch((error) =>
              this.log.warn(
                "Could not flush pending Bay upgrade after job busy requeue",
                {
                  machineId: job.machineId,
                  error: error instanceof Error ? error.message : String(error),
                },
              ),
            );
        }
        await this.alepha.events
          .emit("host:job:busy", {
            job: this.state.summary({ ...job, status: "queued" }),
          })
          .catch(() => {});
        if (job.shared) await this.offerQuietly([job.projectId]);
      }
      return;
    }
    if (
      command.status === "failed" &&
      command.step === "pulling" &&
      !job.reason?.startsWith(HostJobService.PULL_RETRY)
    ) {
      this.log.warn("A job's pull failed: queued again once", {
        jobId: job.id,
        commandId: command.id,
        reason: command.reason,
      });
      const reason =
        `${HostJobService.PULL_RETRY} ${command.reason ?? "the machine could not read the job"}`.slice(
          0,
          2000,
        );
      // A job of the shared queue goes back to it (#E274).
      const moved = job.shared
        ? await this.queueService.unbind(job, { reason })
        : await this.state.transition(job, {
            status: "queued",
            commandId: null,
            startedAt: null,
            reason,
          });
      if (moved && job.machineId && HostJobService.freesMachine(job)) {
        await this.alepha
          .inject(MachineConsoleService)
          .jobEnded(job.machineId)
          .catch((error) =>
            this.log.warn(
              "Could not flush pending Bay upgrade after job pull retry",
              {
                machineId: job.machineId,
                error: error instanceof Error ? error.message : String(error),
              },
            ),
          );
      }
      if (job.shared) {
        await this.offerQuietly([job.projectId]);
      } else if (job.machineId) {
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
        patch.startedAt = this.state.now();
      }
      if (commit && job.commit !== commit) {
        patch.commit = commit;
      }
      if (patch.startedAt || patch.commit) {
        await this.state.transition(job, patch);
      }
      return;
    }
    if (command.status !== "done" && command.status !== "failed") return;
    if (command.step === HOST_COMMAND_STEP_WITHDRAWN) {
      // Its cancel withdrew the command and stopped before ending the job
      // (#Q6536). Not a job moved since `job` was read, which rides on
      // another command.
      await this.end(job.id, {
        status: "cancelled",
        onlyCommand: command.id,
        ...(command.reason ? { reason: command.reason } : {}),
      });
      return;
    }
    if (command.step === HostJobService.STEP_LOST) {
      const asked = await this.cancelAsked(job, command.id, command.createdAt);
      await this.end(job.id, {
        status: asked ? "cancelled" : "failed",
        reason:
          command.reason ?? `${HostJobService.LOST_PREFIX} its machine lost it`,
      });
      return;
    }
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
      ciSteps: outcome?.ciSteps,
    });
  }

  /**
   * Ends every running job whose `job-run` command already ended (#Q5140).
   */
  public async reconcile(): Promise<number> {
    const running = await this.jobs.findMany({
      where: { status: { eq: "running" }, commandId: { isNotNull: true } },
    });
    if (running.length === 0) return 0;
    const ended = await this.commandRows.findMany({
      where: {
        id: { inArray: running.map((job) => job.commandId as string) },
        status: { inArray: ["done", "failed"] },
      },
    });
    const byId = new Map(ended.map((command) => [command.id, command]));
    let count = 0;
    for (const job of running) {
      const command = job.commandId ? byId.get(job.commandId) : undefined;
      if (!command) continue;
      // Between two jobs, never in the middle of ending one.
      this.alepha.context.signal.throwIfAborted();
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
   * Ends every running job its machine lost (#Q5211).
   */
  public async endLost(): Promise<number> {
    const now = this.dateTime.nowMillis();
    const running = await this.jobs.findMany({
      where: { status: { eq: "running" }, commandId: { isNotNull: true } },
    });
    let count = 0;
    for (const job of running) {
      if (!job.machineId || !job.commandId) continue;
      // Never picked up, so never lost (#Q6536): it waits for its machine,
      // and its command's own time ends it.
      if (HostJobStateService.awaitsMachine(job)) continue;
      const last = Date.parse(job.lastEventAt ?? job.startedAt ?? job.queuedAt);
      if (now - last < HostJobService.SILENT_MS) continue;
      const inventory = await this.inventories.findOne({
        where: { machineId: { eq: job.machineId } },
      });
      if (!inventory || Date.parse(inventory.updatedAt) <= last) continue;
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
      orderBy: [{ column: "createdAt", direction: "desc" }],
      limit: 500,
    });
    return cancels.some((row) => row.payload.jobCommandId === commandId);
  }

  /**
   * The `outcome.json` a job-run command's answer holds (#Q4968).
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
   * The job a `job-run` command carries (#Q4432).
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
   * Whether no machine ran the job (#Q6703): it waits in the queue, or its
   * command was withdrawn before one picked it up. One queued again after its
   * pull failed (its reason says so) or that logged something has a log.
   */
  protected static neverStarted(
    job: HostJob,
    outcome: HostJobEndOutcome,
  ): boolean {
    return (
      (job.status === "queued" || Boolean(outcome.onlyCommand)) &&
      !job.startedAt &&
      !job.lastEventAt &&
      !job.reason
    );
  }

  /**
   * Ends a job: the log to the bucket, the key revoked, the event, and the
   * host's next job. A job that never started has no log to store and no work
   * to look for.
   */
  protected async end(
    jobId: string,
    outcome: HostJobEndOutcome,
  ): Promise<HostJob> {
    const job = outcome.read ?? (await this.getRow(jobId));
    if (HOST_JOB_TERMINAL.includes(job.status)) {
      return job;
    }
    if (outcome.onlyCommand && job.commandId !== outcome.onlyCommand) {
      return job;
    }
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
      } else if (job.kind === "agent") {
        const unfinished = await this.bestEffort.run(
          "read whether an ended job left its work unfinished",
          () => this.unfinished.reasonOf(job, this.stepsJobOf(job)),
        );
        if (unfinished) {
          outcome = { ...outcome, status: "failed", reason: unfinished };
        }
      }
    }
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
    const neverStarted = HostJobService.neverStarted(job, outcome);
    const startedAt =
      job.startedAt || neverStarted
        ? undefined
        : await this.state.startOf(job, outcome.status);
    const endedAt = this.state.now();
    const steps = neverStarted
      ? undefined
      : await this.state.finalSteps(job, startedAt, endedAt);
    const patch = {
      status: outcome.status,
      endedAt,
      // What storing an empty log writes.
      ...(neverStarted ? { logBytes: 0 } : {}),
      ...(neverStarted && job.kind === "agent" && !job.input.model
        ? { model: "" }
        : {}),
      ...(startedAt ? { startedAt } : {}),
      ...(steps ? { steps } : {}),
      ...(outcome.reason ? { reason: outcome.reason.slice(0, 2000) } : {}),
      ...(outcome.killedBy ? { killedBy: outcome.killedBy } : {}),
      ...(outcome.exitCode === undefined ? {} : { exitCode: outcome.exitCode }),
      ...(outcome.commit ? { commit: outcome.commit } : {}),
      ...(outcome.warning ? { warning: outcome.warning.slice(0, 2000) } : {}),
      ...(outcome.result === undefined
        ? {}
        : {
            result: outcome.result.slice(0, 32_768),
            ...(outcome.resultTruncated ? { resultTruncated: true } : {}),
          }),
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
    };
    const ending = await this.state.transition(
      job,
      patch,
      outcome.onlyFrom ?? ["queued", "running"],
      outcome.onlyCommand ? { commandId: outcome.onlyCommand } : undefined,
    );
    if (!ending) {
      return await this.getRow(job.id);
    }
    let ended: HostJob;
    try {
      if (!neverStarted) await this.logService.archive(job);
      await this.port.revokeKey(job.id);
      ended = neverStarted
        ? ({ ...job, ...patch } as HostJob)
        : await this.getRow(job.id);
      await this.alepha.events.emit("host:job:ended", {
        job: this.summary(ended),
        ...(outcome.totals ? { totals: outcome.totals } : {}),
        ...(steps ? { steps } : {}),
        ...(outcome.ciSteps ? { ciSteps: outcome.ciSteps } : {}),
        ...(neverStarted ? { neverStarted: true as const } : {}),
      });
    } finally {
      // Whatever failed above (#Q6091): the row is terminal, so nothing ends
      // this job again, and nothing dispatches a child of an ended parent.
      await this.queueService.cancelChildren(job.id);
    }
    if (!job.machineId) return ended;
    let machine: Machine | undefined;
    // One that waited in the queue held no slot of the machine, so its end
    // brings no upgrade closer.
    if (job.status !== "queued" && HostJobService.freesMachine(ended)) {
      machine = await this.alepha
        .inject(MachineConsoleService)
        .jobEnded(job.machineId)
        .catch((error) => {
          this.log.warn("Could not flush pending Bay upgrade after job ended", {
            machineId: job.machineId,
            error: error instanceof Error ? error.message : String(error),
          });
          return undefined;
        });
    }
    await this.pump(job.machineId, {
      ...(machine ? { machine } : {}),
      offerBusy: true,
    });
    // Its workspace is free (#E274): a machine that did not fit the job it
    // held back, or any other, may take a waiting one now.
    await this.offerQuietly([job.projectId]);
    return ended;
  }

  /**
   * Offers the shared queue of these projects, or of all of them (#E274),
   * logging rather than failing what called it.
   */
  public async offerQuietly(projectIds?: number[]): Promise<void> {
    await this.queueService.offer(projectIds).catch((error) =>
      this.log.warn("The shared queue was not offered", {
        projectIds,
        error,
      }),
    );
  }

  /**
   * The jobs a machine took from the shared queue and never picked up while
   * its link has been closed a minute go back to it, and every waiting job
   * is offered (#E274). The minute job runs it.
   */
  public tendShared(): Promise<number> {
    return this.queueService.tendShared();
  }

  /**
   * Why a job of the shared queue still waits, read now (#E274).
   */
  public waitReasonOf(job: HostJob): Promise<string | undefined> {
    return this.queueService.waitReasonOf(job);
  }

  /**
   * A machine's inventory changed (an agent installed or signed in, a
   * wider lane): the waiting jobs of the shared queue may fit it now.
   */
  protected readonly onMachineInventory = $hook({
    on: "machine:inventory",
    handler: async () => {
      await this.offerQuietly();
    },
  });
}
