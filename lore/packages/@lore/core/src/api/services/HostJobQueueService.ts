import { $inject, Alepha, AlephaError } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository, DatabaseProvider, sql } from "alepha/orm";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "alepha/server";

import type { MachineJobCiStep } from "../../machine/schemas/machineFrameSchemas.ts";
import { type HostJob, hostJobs } from "../entities/hostJobs.ts";
import { machineCommands } from "../entities/machineCommands.ts";
import { machineProjects } from "../entities/machineProjects.ts";
import { type Machine, machines } from "../entities/machines.ts";
import { projects } from "../entities/projects.ts";
import type { HostJobTotals } from "../schemas/hostJobTotalsSchema.ts";
import { HOST_JOB_TERMINAL } from "../schemas/hostJobValues.ts";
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
import { MachineCommandService } from "./MachineCommandService.ts";

/**
 * Outcome passed to the registered lifecycle `end` handler when the queue
 * service terminates a job directly (dispatch refusal, enqueue error, or
 * pre-start cancellation).
 */
export interface HostJobEndOutcome {
  status: "succeeded" | "failed" | "cancelled" | "timed_out";
  reason?: string;
  killedBy?: "memory";
  exitCode?: number;
  commit?: string;
  warning?: string;
  result?: string;
  resultTruncated?: boolean;
  totals?: HostJobTotals;
  ciSteps?: MachineJobCiStep[];
  /**
   * End the job only from these statuses, in the same conditional write:
   * `["queued"]` leaves a job the pump started meanwhile running (#Q5828).
   * Absent, a queued or a running job.
   */
  onlyFrom?: Array<"queued" | "running">;
  /**
   * End the job only while it rides on this command, in the same conditional
   * write (#Q6536): a job moved since its command was read is another
   * machine's.
   */
  onlyCommand?: string;
  /**
   * The job as the caller has just read it. The write that ends it stays
   * conditional on its status.
   */
  read?: HostJob;
}

/**
 * What {@link HostJobQueueService.pump} is told by a caller.
 */
export interface HostJobPumpOptions {
  /**
   * The machine's row, already read.
   */
  machine?: Machine;
  runners?: MachineRunners;
  /**
   * A job of the machine ended: offers again the ones it had acked busy.
   */
  offerBusy?: boolean;
}

/**
 * Lane queuing, dispatch, move, cancel, freeze, resume, and workspace
 * cleanup for host jobs (#Q5470). Depends only on `HostJobStateService` and
 * `HostJobSpecService` (never on `HostJobService`); terminal transitions
 * invoke the lifecycle `end` callback registered by `HostJobService`.
 */
export class HostJobQueueService {
  /**
   * The commands that stop the machine's Bay (#Q5290): its stop kills every
   * job it runs, so none is dispatched while one is open.
   */
  public static readonly STOPPING_KINDS = ["bay-restart", "upgrade"] as const;

  /**
   * What a `job-run` command gets beyond its job's own time before the
   * sweep fails it (#Q4718).
   */
  public static readonly RUN_MARGIN_SECONDS = 600;

  /**
   * How many of a machine's queued jobs one pump looks at, the oldest first.
   */
  public static readonly PUMP_PAGE = 50;

  /**
   * Why a job ended that was cancelled before its machine picked it up.
   */
  public static readonly CANCELLED_UNCLAIMED =
    "Cancelled before its machine picked it up";

  protected readonly log = $logger();
  protected readonly alepha = $inject(Alepha);
  protected readonly jobs = $repository(hostJobs);
  protected readonly machines = $repository(machines);
  protected readonly commandRows = $repository(machineCommands);
  protected readonly loans = $repository(machineProjects);
  protected readonly projects = $repository(projects);
  protected readonly commands = $inject(MachineCommandService);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly database = $inject(DatabaseProvider);
  protected readonly state = $inject(HostJobStateService);
  protected readonly specService = $inject(HostJobSpecService);
  protected readonly port = $inject(HostJobs);

  protected endHandler?: (
    jobId: string,
    outcome: HostJobEndOutcome,
  ) => Promise<HostJob>;

  /**
   * Registers the lifecycle `end` handler owned by `HostJobService` so the
   * queue never creates a circular DI edge back to the lifecycle orchestrator.
   */
  public registerEnd(
    handler: (jobId: string, outcome: HostJobEndOutcome) => Promise<HostJob>,
  ): void {
    this.endHandler = handler;
  }

  protected async endJob(
    jobId: string,
    outcome: HostJobEndOutcome,
  ): Promise<HostJob> {
    if (!this.endHandler) {
      throw new AlephaError("HostJobQueueService end handler is not wired");
    }
    return this.endHandler(jobId, outcome);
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
    const runners = await this.state.runnersOf(machine.id);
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
      ...(request.parentJobId ? { parentJobId: request.parentJobId } : {}),
      subjectType: request.subjectType,
      subjectId: request.subjectId,
      ...(request.prompt ? { prompt: request.prompt } : {}),
      ...(request.promptHash ? { promptHash: request.promptHash } : {}),
      ...(request.bot ? { bot: request.bot } : {}),
      ...(request.args ? { args: request.args } : {}),
      ...(request.cause ? { cause: request.cause } : {}),
      queuedAt: this.state.now(),
    });
    this.state.announce(created, created.status, machine.projectId);
    await this.pump(machine.id, { machine, runners });
    return this.state.summary(await this.state.getRow(created.id));
  }

  /**
   * Dispatches the machine's oldest queued jobs, up to its free slots, lane
   * by lane (#Q4525, #Q4892).
   */
  public async pump(
    machineId: string,
    loaded?: HostJobPumpOptions,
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
    const pendingUpgrade = Boolean(machine.pendingUpgradeVersion);
    const runners = loaded?.runners ?? (await this.state.runnersOf(machineId));
    const running = await this.jobs.findMany({
      where: { machineId: { eq: machineId }, status: { eq: "running" } },
    });
    const width = (lane: "write" | "read" | "chat") =>
      Math.max(0, runners?.lanes?.[lane] ?? 1);
    const runningIn = (lane: "write" | "read" | "chat") =>
      running.filter((job) => this.state.lane(job) === lane && !job.parentJobId)
        .length;
    const free = {
      write: width("write") - runningIn("write"),
      read: width("read") - runningIn("read"),
      chat: width("chat") - runningIn("chat"),
    };
    const laneOf = (job: HostJob): "write" | "read" | "chat" =>
      this.state.lane(job);
    const activeParents = new Set(
      running
        .filter((job) => !job.parentJobId && Boolean(job.commandId))
        .map((job) => job.id),
    );
    const queued = await this.jobs.findMany({
      where: { machineId: { eq: machineId }, status: { eq: "queued" } },
      orderBy: [{ column: "queuedAt", direction: "asc" }],
      limit: HostJobQueueService.PUMP_PAGE,
    });
    // Written only when one of them was acked busy, or may be past the page.
    if (
      loaded?.offerBusy &&
      (queued.length === HostJobQueueService.PUMP_PAGE ||
        queued.some((job) => job.busyAt))
    ) {
      await this.offerBusy(machineId);
      for (const job of queued) job.busyAt = undefined;
    }
    const hasQueuedChild = queued.some((job) => Boolean(job.parentJobId));
    if (
      (pendingUpgrade && !hasQueuedChild) ||
      (free.write <= 0 && free.read <= 0 && free.chat <= 0 && !hasQueuedChild)
    ) {
      return;
    }
    const held = new Set(
      running
        .filter(
          (job) =>
            this.state.lane(job) === "write" &&
            !job.parentJobId &&
            job.kind === "agent",
        )
        .map((job) => `${job.projectId}/${job.input.workspace ?? ""}`),
    );
    for (const next of queued) {
      if (next.busyAt) continue;
      const isChild = Boolean(next.parentJobId);
      const lane = laneOf(next);
      if (isChild) {
        if (!activeParents.has(next.parentJobId!)) continue;
      } else {
        // Hold new top-level jobs while draining for a deferred upgrade (#Q5687),
        // while still letting already-running parent jobs dispatch child runs.
        if (pendingUpgrade) continue;
        if (free[lane] <= 0) continue;
      }
      const workspace = `${next.projectId}/${next.input.workspace ?? ""}`;
      if (!isChild && next.kind === "agent" && held.has(workspace)) continue;
      if (
        !(await this.state.transition(next, { status: "running" }, ["queued"], {
          machineId,
        }))
      ) {
        continue;
      }
      const refusal = await this.specService
        .refusalOf(runners, next, machine)
        .catch((error) =>
          error instanceof Error
            ? `Lore could not check the job before it started: ${error.message}`
            : "Lore could not check the job before it started",
        );
      if (refusal) {
        await this.endJob(next.id, { status: "failed", reason: refusal });
        continue;
      }
      if (!isChild) {
        free[lane] -= 1;
        if (this.state.lane(next) === "write" && next.kind === "agent") {
          held.add(workspace);
        }
      }
      await this.refreshPrompt(next);
      try {
        await this.commands.enqueue(
          machine,
          {
            kind: "job-run",
            payload: { app: "", environment: "", jobId: next.id },
            timeoutSeconds:
              next.input.timeoutSeconds +
              HostJobQueueService.RUN_MARGIN_SECONDS,
          },
          next.startedBy,
          {
            // Before the frame (#Q6067): the machine answers it within
            // milliseconds, and a log frame finds its job by this id.
            beforeSend: async (command) => {
              await this.jobs.updateMany(
                { id: { eq: next.id }, status: { eq: "running" } },
                { commandId: command.id },
              );
            },
          },
        );
      } catch (error) {
        await this.endJob(next.id, {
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
   * Rewrites the prompt of a job that is starting with what changed while it
   * was queued (#Q6234): the machine pulls it from the row. A failed refresh
   * runs the job with the prompt it was queued with.
   */
  protected async refreshPrompt(job: HostJob): Promise<void> {
    try {
      const prompt = await this.port.refreshPrompt(job);
      if (prompt === undefined) return;
      await this.jobs.updateById(job.id, { input: { ...job.input, prompt } });
    } catch (error) {
      this.log.warn("Job started with the prompt it was queued with", {
        jobId: job.id,
        error,
      });
    }
  }

  /**
   * Whether a command that stops the machine's Bay is open.
   */
  protected async stopping(machineId: string): Promise<boolean> {
    const open = await this.commandRows.findOne({
      where: {
        machineId: { eq: machineId },
        kind: { inArray: [...HostJobQueueService.STOPPING_KINDS] },
        status: { inArray: ["pending", "sent", "running"] },
      },
    });
    return open !== undefined;
  }

  /**
   * Tells what follows a job's machine that it changed (#Q6538). The move is
   * written: a listener that fails does not undo it.
   */
  protected async announceMoved(jobId: string): Promise<void> {
    const job = await this.state.getRow(jobId);
    await this.alepha.events
      .emit("host:job:moved", { job: this.state.summary(job) })
      .catch((error) =>
        this.log.warn("A listener failed on a moved job", { jobId, error }),
      );
  }

  /**
   * Asks every host that ran a job for this project to delete its job
   * workspaces, or one of them (#Q4218).
   */
  public async removeWorkspaces(
    projectId: number,
    workspace?: string,
  ): Promise<number> {
    const ofProject = {
      projectId: { eq: projectId },
      kind: { eq: "agent" as const },
      machineId: { isNotNull: true as const },
    };
    // The workspace is matched in the database (#Q5994): an agent job's row
    // carries its prompt and its reply, and a project has thousands. `->>`
    // reads the key the same way on SQLite and Postgres.
    const ran = await this.jobs.findMany({
      where: workspace
        ? {
            and: [
              ofProject,
              sql`${this.jobs.table.input} ->> 'workspace' = ${workspace}`,
            ],
          }
        : ofProject,
      columns: ["machineId"],
      distinct: ["machineId"],
    });
    const machineIds = ran.flatMap((job) => job.machineId ?? []);
    if (!machineIds.length) return 0;
    const project = await this.specService.projectDirName(projectId);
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
   * Cancels a job: a queued one ends at once, and so does one no machine has
   * picked up, its command withdrawn (#Q6536). A running one is sent a
   * `job-cancel` and ends when the machine says it has.
   */
  public async cancel(
    jobId: string,
    by?: string,
    options?: HostJobCancelOptions,
  ): Promise<HostJob> {
    const { read, ...again } = options ?? {};
    const job = read ?? (await this.state.getRow(jobId));
    if (HOST_JOB_TERMINAL.includes(job.status)) {
      return job;
    }
    // A chat's cancel checked while the job was queued, and nobody confirmed
    // it (#Q5828): a job that started since is not stopped unasked.
    const started = new ConflictError(
      `Job ${job.id} started running after this cancel was checked: stopping a running job needs the member's confirmation. Call job_cancel again to ask for it.`,
    );
    const unclaimed =
      HostJobStateService.awaitsMachine(job) && Boolean(job.commandId);
    if (options?.unlessStarted && !unclaimed) {
      if (job.status !== "queued") throw started;
      // Ended only if still queued, in one write: the pump may start it
      // between this read and the end.
      const ended = await this.endJob(job.id, {
        status: "cancelled",
        reason: "Cancelled before it started",
        onlyFrom: ["queued"],
        read: job,
      });
      if (ended.status !== "cancelled") throw started;
      return ended;
    }
    if (job.status === "queued") {
      const ended = await this.endJob(job.id, {
        status: "cancelled",
        reason: "Cancelled before it started",
        onlyFrom: ["queued"],
        read: job,
      });
      // The pump sent it between this read and the end: it is cancelled as a
      // job a machine may run.
      return HOST_JOB_TERMINAL.includes(ended.status)
        ? ended
        : this.cancel(jobId, by, again);
    }
    if (!job.commandId) {
      return this.endJob(job.id, {
        status: "cancelled",
        reason: "Cancelled before it started",
      });
    }
    if (
      await this.commands.withdraw(
        job.commandId,
        HostJobQueueService.CANCELLED_UNCLAIMED,
      )
    ) {
      return this.endJob(job.id, {
        status: "cancelled",
        reason: HostJobQueueService.CANCELLED_UNCLAIMED,
        onlyCommand: job.commandId,
        read: job,
      });
    }
    // Its machine picked it up since the check.
    if (options?.unlessStarted) throw started;
    // Moved since it was read: it rides on another command, or on none.
    const now = await this.state.getRow(job.id);
    if (now.commandId !== job.commandId) {
      return this.cancel(jobId, by, again);
    }
    const command = await this.commandRows.findOne({
      where: { id: { eq: job.commandId } },
    });
    if (!command || command.status === "done" || command.status === "failed") {
      return this.endJob(job.id, {
        status: "cancelled",
        reason: command
          ? `Cancelled after its run had already ended (${command.status}${command.reason ? `: ${command.reason}` : ""})`
          : "Cancelled: its run is gone",
      });
    }
    const machine = await this.state.machineOf(job);
    await this.commands.enqueue(
      machine,
      {
        kind: "job-cancel",
        payload: { app: "", environment: "", jobCommandId: job.commandId },
      },
      by,
    );
    await this.cancelChildren(job.id, by);
    return job;
  }

  /**
   * Cancels any still-queued or running child jobs inheriting `parentJobId`'s
   * slot (#Q5505).
   */
  public async cancelChildren(parentJobId: string, by?: string): Promise<void> {
    const children = await this.jobs.findMany({
      where: {
        parentJobId: { eq: parentJobId },
        status: { inArray: ["queued", "running"] },
      },
    });
    for (const child of children) {
      await this.cancel(child.id, by).catch((error) =>
        this.log.warn("Could not cancel a child job", {
          parentJobId,
          childJobId: child.id,
          error,
        }),
      );
    }
  }

  /**
   * Moves a job that is still queued to another machine (#Q5293), or one
   * sent to a machine that has not picked it up (#Q6536): an offline one,
   * which never runs it once it is back.
   */
  public async move(jobId: string, machineId: string): Promise<HostJob> {
    const job = await this.state.getRow(jobId);
    const unclaimed =
      HostJobStateService.awaitsMachine(job) && Boolean(job.commandId);
    if (!unclaimed && (job.status !== "queued" || job.commandId)) {
      throw new ConflictError(
        `Job ${job.id} is ${job.status}: only a queued job can move to another machine, or one its machine has not picked up`,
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
    if (job.parentJobId) {
      throw new ConflictError(
        "This child job runs inside its parent job's slot on the same machine: it cannot move",
      );
    }
    if (this.state.lane(job) === "chat") {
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
    const refusal = await this.specService.refusalOf(
      await this.state.runnersOf(target.id),
      job,
      target,
    );
    if (refusal) {
      throw new BadRequestError(
        `Job ${job.id} cannot run on "${target.slug}": ${refusal}`,
      );
    }
    const written = unclaimed
      ? await this.requeueOn(job, target)
      : (
          await this.jobs.updateMany(
            {
              id: { eq: job.id },
              status: { eq: "queued" },
              commandId: { isNull: true },
            },
            { machineId: target.id, busyAt: null },
          )
        ).length > 0;
    if (!written) {
      const now = await this.state.getRow(job.id);
      throw new ConflictError(
        `Job ${job.id} is ${now.status}: it started before it could move`,
      );
    }
    if (unclaimed) {
      this.log.info("Host job transition", {
        jobId: job.id,
        machineId: job.machineId,
        from: "running",
        to: "queued",
        commandId: job.commandId,
        reason: "moved before its machine picked it up",
      });
    }
    this.log.info("Host job moved", {
      jobId: job.id,
      from: job.machineId,
      to: target.id,
    });
    this.state.announce(job, "queued");
    this.state.announce({ ...job, machineId: target.id }, "queued");
    await this.announceMoved(job.id);
    await this.pump(target.id);
    if (job.machineId) await this.pump(job.machineId);
    return this.state.getRow(job.id);
  }

  /**
   * Withdraws the command no machine picked up and queues its job on
   * `target` (#Q6536), both or neither: the sweep never finds a running job
   * whose command was withdrawn. False when the machine picked it up first,
   * or the job ended.
   */
  protected async requeueOn(job: HostJob, target: Machine): Promise<boolean> {
    const commandId = job.commandId;
    if (!commandId) return false;
    return await this.database.transactional(async () => {
      if (
        !(await this.commands.withdraw(
          commandId,
          `Withdrawn: its job moved to machine "${target.slug}"`,
        ))
      ) {
        return false;
      }
      const written = await this.jobs.updateMany(
        {
          id: { eq: job.id },
          status: { eq: "running" },
          commandId: { eq: commandId },
        },
        {
          status: "queued",
          machineId: target.id,
          commandId: null,
          busyAt: null,
        },
      );
      return written.length > 0;
    });
  }

  /**
   * Refuses a job not started by a member's own hand while the project's
   * jobs are frozen (#Q4917).
   */
  protected async assertNotFrozen(request: HostJobRequest): Promise<void> {
    if (request.kind === "ci") return;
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
   * Freezes the project's jobs, or unfreezes them (#Q4917).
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
      if (job.kind === "ci") continue;
      if ((await this.cancel(job.id, by)).status === "cancelled") cancelled++;
    }
    return { frozenAt, cancelled };
  }

  /**
   * The machine's Bay restarted or upgraded, or gave up doing so (#Q5290),
   * or a Bay said `hello` (#Q5313): what it acked busy meanwhile may start
   * now, and the queue it held back is offered.
   */
  public async resume(machineId: string): Promise<void> {
    await this.offerBusy(machineId);
    await this.pump(machineId).catch((error) =>
      this.log.warn("The queue a Bay restart held back was not offered", {
        machineId,
        error,
      }),
    );
  }

  /**
   * Forgets that the machine had acked its queued jobs busy.
   */
  protected async offerBusy(machineId: string): Promise<void> {
    await this.jobs.updateMany(
      {
        machineId: { eq: machineId },
        status: { eq: "queued" },
        busyAt: { isNotNull: true },
      },
      { busyAt: null },
    );
  }
}

/**
 * How {@link HostJobQueueService.cancel} cancels (#Q5828).
 */
export interface HostJobCancelOptions {
  /**
   * Cancel only a job that still waits, queued or not picked up by its
   * machine (#Q6536), and refuse one that started:
   * a chat's cancel nobody confirmed, checked while the job was queued.
   */
  unlessStarted?: boolean;
  /**
   * The job as the caller has just read it. Every write a cancel makes is
   * conditional on what it says.
   */
  read?: HostJob;
}
