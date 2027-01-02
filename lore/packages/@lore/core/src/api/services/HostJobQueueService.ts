import { $inject, $pipeline, Alepha, AlephaError } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $lock } from "alepha/lock";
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
  HostJobPlacement,
  type PlacementSnapshot,
} from "./HostJobPlacement.ts";
import {
  HostJobs,
  type HostJobRequest,
  type HostJobSummary,
  type HostJobWriteHold,
} from "./HostJobs.ts";
import { HostJobSpecService } from "./HostJobSpecService.ts";
import {
  HostJobStateService,
  type MachineRunners,
} from "./HostJobStateService.ts";
import { MachineCommandService } from "./MachineCommandService.ts";
import { MachineService } from "./MachineService.ts";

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
  /**
   * The placement its caller read, reused (#E274): its project's snapshot,
   * whether the machine is stopping, and the job it chose this machine for,
   * not chosen again.
   */
  placed?: {
    snapshot: PlacementSnapshot;
    stopping: boolean;
    jobId: string;
  };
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
   * How many queued jobs one read of a pump takes, the oldest first: a
   * machine's own, and a page of the shared queue (#E274).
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
  protected readonly placement = $inject(HostJobPlacement);
  protected readonly machineService = $inject(MachineService);

  /**
   * How long a machine's link stays closed before the shared jobs it took
   * and never picked up go back to the shared queue (#E274): a deploy of
   * Lore closes every link for a few seconds.
   */
  public static readonly OFFLINE_RETURN_MS = 60_000;

  /**
   * How long a freeze waits for a job whose command has just ended to move,
   * before it tries to cancel it again.
   */
  public static readonly REQUEUE_WAIT_MS = 100;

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
   * Queues a job and dispatches it when its machine is free. A job that
   * names no machine waits in its project's shared queue (#E274).
   */
  public async start(request: HostJobRequest): Promise<HostJobSummary> {
    if (!request.machineId) return this.startShared(request);
    const machine = await this.machines.findOne({
      where: { id: { eq: request.machineId } },
    });
    if (!machine) {
      throw new NotFoundError("No such machine");
    }
    const runners = await this.assertRuns(machine, request.projectId);
    await this.assertNotFrozen(request);
    const created = await this.jobs.create({
      ...this.rowOf(request),
      machineId: machine.id,
    });
    this.state.announce(created, created.status, machine.projectId);
    await this.pump(machine.id, { machine, runners });
    return {
      ...this.state.summary(await this.state.getRow(created.id)),
      machine: machine.slug,
    };
  }

  /**
   * Queues a job that names no machine (#E274): refused when no Auto or
   * Spare machine could ever run it, with each one's reason; else it waits
   * unbound, and the machine the chooser picks is offered it now.
   *
   * A fresh run of a workspace whose last job left unpushed work kept on a
   * machine names that machine instead, whatever its New runs value, so its
   * refusal shows the work to somebody. A landing run is not concerned: its
   * worktree is rebuilt every time.
   *
   * A source that resumes (a landing fix on a run's branch, #Q6940) goes to
   * that machine too, and runs there in the worktree it kept. With none kept
   * there is nothing to resume: it starts from the branch as it was pushed,
   * on any machine.
   */
  protected async startShared(
    request: HostJobRequest,
  ): Promise<HostJobSummary> {
    if (
      request.parentJobId ||
      this.state.lane({ kind: request.kind, input: request.input }) ===
        "chat" ||
      request.input.session?.resume
    ) {
      throw new BadRequestError(
        "This job continues work kept on one machine: it must name that machine",
      );
    }
    await this.assertNotFrozen(request);
    const snapshot = await this.placement.snapshot(request.projectId);
    // The workspace's last job, read once: for unpushed work, and for the
    // machine the chooser prefers.
    const last =
      request.kind === "agent"
        ? await this.placement.lastJobOf(
            request.projectId,
            request.input.workspace,
          )
        : undefined;
    if (
      !request.input.source?.disposable &&
      last?.warning &&
      last.machineId &&
      snapshot.hosts.some((host) => host.machine.id === last.machineId)
    ) {
      return this.start({ ...request, machineId: last.machineId });
    }
    const input = HostJobQueueService.unresumed(request.input);
    const job = { projectId: request.projectId, kind: request.kind, input };
    const fits = await this.placement.survey(job, snapshot);
    const never = HostJobPlacement.never(fits);
    if (never) throw new BadRequestError(never);
    const created = await this.jobs.create({
      ...this.rowOf({ ...request, input }),
      shared: true,
    });
    this.state.announce(created, created.status);
    const { machineId } = await this.placement.choose(job, snapshot, {
      fits,
      last: last?.machineId ?? null,
    });
    const chosen = snapshot.hosts.find((host) => host.machine.id === machineId);
    if (chosen) {
      await this.pump(chosen.machine.id, {
        machine: chosen.machine,
        runners: chosen.runners,
        placed: { snapshot, stopping: chosen.stopping, jobId: created.id },
      });
    }
    const summary = this.state.summary(await this.state.getRow(created.id));
    const taken = snapshot.hosts.find(
      (host) => host.machine.id === summary.machineId,
    );
    return {
      ...summary,
      ...(taken
        ? { machine: taken.machine.slug }
        : { waits: HostJobPlacement.waitReason(fits) }),
    };
  }

  /**
   * A shared job's input once no machine kept its worktree (#Q6940): its
   * source resumes nothing, so the job stays free to move. A landing run's
   * disposable source is left as it is.
   */
  protected static unresumed(
    input: HostJobRequest["input"],
  ): HostJobRequest["input"] {
    if (!input.source?.resume || input.source.disposable) return input;
    const { resume: _resume, ...source } = input.source;
    return { ...input, source };
  }

  /**
   * The row a request queues, its machine aside.
   */
  protected rowOf(request: HostJobRequest) {
    return {
      ...(request.id ? { id: request.id } : {}),
      projectId: request.projectId,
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
    };
  }

  /**
   * Why a job of the shared queue still waits, read now (#E274), or a write
   * job bound to a machine kept for an exclusive one (#Q6816).
   */
  public async waitReasonOf(job: HostJob): Promise<string | undefined> {
    if (job.status !== "queued") return undefined;
    if (job.machineId) {
      if (!HostJobQueueService.takesWriteSlot(job)) return undefined;
      const hold = (await this.port.writeHolds([job.machineId])).get(
        job.machineId,
      );
      if (!hold || HostJobQueueService.holds(hold, job)) return undefined;
      const machine = await this.state.machineOf(job);
      return HostJobs.heldReason(machine.slug, hold);
    }
    return HostJobPlacement.waitReason(await this.placement.survey(job));
  }

  /**
   * Dispatches the machine's oldest queued jobs, up to its free slots, lane
   * by lane (#Q4525, #Q4892): its own queue and the shared queue of every
   * project it serves as Auto or Spare (#E274), oldest first together. A
   * shared job goes to the machine the chooser picks: when that is another
   * one, it is offered the job (`relay`), once.
   */
  public async pump(
    machineId: string,
    loaded?: HostJobPumpOptions,
    options?: { relay?: boolean },
  ): Promise<void> {
    const machine =
      loaded?.machine ??
      (await this.machines.findOne({
        where: { id: { eq: machineId } },
      }));
    if (!machine) {
      return;
    }
    if (loaded?.placed?.stopping ?? (await this.stopping(machineId))) {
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
      // An exclusive job has the whole lane until its machine ends it
      // (#Q6816), cancelled or not.
      write: running.some((job) => job.input.exclusive)
        ? 0
        : width("write") - runningIn("write"),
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
    // Its own queue and, when it has room, the shared queue of the
    // projects it serves as Auto or Spare (#E274), in one read. A full page
    // reads both on apart, so that no shared job hides one naming it.
    const takesShared =
      !pendingUpgrade &&
      (free.write > 0 || free.read > 0) &&
      Boolean(runners && !runners.error) &&
      this.machineService.isOnline(machine);
    const first = await this.jobs.findMany({
      where: {
        status: { eq: "queued" },
        ...(takesShared
          ? {
              or: [
                { machineId: { eq: machineId } },
                { machineId: { isNull: true }, and: [this.serves(machineId)] },
              ],
            }
          : { machineId: { eq: machineId } }),
      },
      orderBy: [{ column: "queuedAt", direction: "asc" }],
      limit: HostJobQueueService.PUMP_PAGE,
    });
    const full = takesShared && first.length === HostJobQueueService.PUMP_PAGE;
    const bound = full
      ? await this.jobs.findMany({
          where: { machineId: { eq: machineId }, status: { eq: "queued" } },
          orderBy: [{ column: "queuedAt", direction: "asc" }],
          limit: HostJobQueueService.PUMP_PAGE,
        })
      : first.filter((job) => job.machineId);
    // Written only when one of them was acked busy, or may be past the page
    // or in a shared queue this pass did not read.
    if (
      loaded?.offerBusy &&
      (!takesShared ||
        first.length === HostJobQueueService.PUMP_PAGE ||
        first.some((job) => job.busyAt))
    ) {
      await this.freeBusy(machineId);
      for (const job of [...first, ...bound]) {
        if (!job.machineId && job.busyOn !== machineId) continue;
        job.busyAt = undefined;
        job.busyOn = undefined;
      }
    }
    const hasQueuedChild = bound.some((job) => Boolean(job.parentJobId));
    if (
      (pendingUpgrade && !hasQueuedChild) ||
      (free.write <= 0 && free.read <= 0 && free.chat <= 0 && !hasQueuedChild)
    ) {
      return;
    }
    const shared: HostJob[] = first.filter((job) => !job.machineId);
    if (full) {
      shared.push(...(await this.sharedFor(machineId, shared.length)));
    }
    // The exclusive job the lane is kept for is the youngest of its queue: the
    // write jobs its hold keeps waiting would hide it past a full page, and
    // nothing would ever start (#Q6816).
    if (bound.length === HostJobQueueService.PUMP_PAGE && free.write > 0) {
      const kept = (await this.port.writeHolds([machineId])).get(machineId);
      const first =
        kept &&
        (await this.jobs.findOne({
          where: {
            machineId: { eq: machineId },
            status: { eq: "queued" },
            subjectId: { eq: kept.subjectId },
          },
        }));
      if (first && !bound.some((job) => job.id === first.id)) bound.push(first);
    }
    const queued = [...bound, ...shared].sort((a, b) =>
      a.queuedAt.localeCompare(b.queuedAt),
    );
    // The workspaces a write job holds on this machine, and those this pass
    // gives; one held on another machine is refused by the claim's write.
    const held = new Set(
      running
        .filter((job) => HostJobPlacement.locks(job))
        .map((job) => `${job.projectId}/${job.input.workspace ?? ""}`),
    );
    const snapshots = new Map<number, Promise<PlacementSnapshot>>();
    const placed = loaded?.placed;
    if (placed) {
      snapshots.set(
        placed.snapshot.projectId,
        Promise.resolve(placed.snapshot),
      );
    }
    const snapshotOf = (projectId: number) => {
      let snap = snapshots.get(projectId);
      if (!snap) {
        snap = this.placement.snapshot(projectId);
        snapshots.set(projectId, snap);
      }
      return snap;
    };
    const relays = new Set<string>();
    // Set once a write job could not start: the lane may be held (#Q6816).
    let hold: ReturnType<HostJobs["writeHolds"]> | undefined;
    for (const next of queued) {
      const isShared = !next.machineId;
      if (next.busyAt && (!isShared || next.busyOn === machineId)) continue;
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
      // Any top-level agent job waits while a write job holds its
      // workspace; a write job takes the hold.
      const guarded = !isChild && next.kind === "agent";
      const locks = guarded && lane === "write";
      if (guarded && held.has(workspace)) continue;
      if (isShared && next.id !== placed?.jobId) {
        const snap = await snapshotOf(next.projectId);
        const { machineId: chosen } = await this.placement.choose(next, snap);
        if (!chosen) continue;
        if (chosen !== machineId) {
          if (options?.relay !== false) relays.add(chosen);
          continue;
        }
      }
      if (hold && !isChild && lane === "write") {
        const kept = (await hold).get(machineId);
        if (kept && !HostJobQueueService.holds(kept, next)) continue;
      }
      if (!(await this.claim(next, machineId, guarded))) {
        // Each claim reads the hold itself: this read spares those of the
        // write jobs behind it.
        if (!isChild && lane === "write") {
          hold ??= this.port.writeHolds([machineId]);
        }
        continue;
      }
      // The next choice sees this slot taken.
      const snap = snapshots.get(next.projectId);
      if (snap) (await snap).running.push({ ...next, machineId });
      const jobRefusal = await this.specService
        .jobRefusalOf(next)
        .catch((error) =>
          error instanceof Error
            ? `Lore could not check the job before it started: ${error.message}`
            : "Lore could not check the job before it started",
        );
      const refusal =
        jobRefusal ??
        (await this.specService
          .machineRefusalOf(runners, next, machine)
          .catch((error) =>
            error instanceof Error
              ? `Lore could not check the job before it started: ${error.message}`
              : "Lore could not check the job before it started",
          ));
      if (refusal) {
        if (!jobRefusal && isShared) {
          // The machine does not fit after all: back to the shared queue,
          // never offered to it again before one of its jobs ends.
          await this.unbind(
            { ...next, machineId, status: "running" },
            { busyOn: machineId },
          );
          continue;
        }
        await this.endJob(next.id, { status: "failed", reason: refusal });
        continue;
      }
      if (!isChild) {
        free[lane] -= 1;
        if (locks) held.add(workspace);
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
    for (const other of relays) {
      await this.pump(other, undefined, { relay: false }).catch((error) =>
        this.log.warn("A shared job was not offered to its machine", {
          machineId: other,
          error,
        }),
      );
    }
  }

  /**
   * Starts a queued job on a machine, in one conditional write: a job of
   * the shared queue only while it is still unbound, so two machines freed
   * at once never take the same one (#E274). A top-level agent job is
   * claimed one at a time per project, across replicas, its workspace read
   * again under the lock. A top-level write job is claimed one at a time per
   * machine too (#Q6816): see {@link writeLaneOpen}.
   */
  protected async claim(
    job: HostJob,
    machineId: string,
    guarded: boolean,
  ): Promise<boolean> {
    const transition = () =>
      this.state.transition(
        { ...job, machineId },
        { status: "running", machineId, busyAt: null, busyOn: null },
        ["queued"],
        {
          ...(job.machineId ? { machineId } : { unbound: true }),
          ...(guarded ? { where: this.workspaceFree(job) } : {}),
        },
      );
    const write = HostJobQueueService.takesWriteSlot(job)
      ? () =>
          this.startLocked(
            machineId,
            async () =>
              (await this.writeLaneOpen(job, machineId)) && transition(),
          )
      : transition;
    if (!guarded) return write();
    return this.claimLocked(job.projectId, write);
  }

  /**
   * Whether a top-level write job may start on the machine (#Q6816): not
   * while its write lane is held for another one, and the exclusive job the
   * lane is held for only once no other write job runs. Read under the
   * machine's lock, so an exclusive job and another never both start.
   */
  protected async writeLaneOpen(
    job: HostJob,
    machineId: string,
  ): Promise<boolean> {
    const hold = (await this.port.writeHolds([machineId])).get(machineId);
    if (hold && !HostJobQueueService.holds(hold, job)) return false;
    if (!job.input.exclusive) return true;
    // Its hold is gone: it was cancelled, and its end is on the way.
    if (!hold) return false;
    const running = await this.jobs.findMany({
      where: {
        machineId: { eq: machineId },
        status: { eq: "running" },
        parentJobId: { isNull: true },
      },
      columns: ["id", "kind", "input"],
    });
    return !running.some((it) => this.state.lane(it) === "write");
  }

  /**
   * Whether a job takes a slot of its machine's write lane: a child runs in
   * its parent's.
   */
  public static takesWriteSlot(
    job: Pick<HostJob, "kind" | "input" | "parentJobId">,
  ): boolean {
    return !job.parentJobId && HostJobStateService.laneOf(job) === "write";
  }

  /**
   * Whether the lane is held for this very job.
   */
  protected static holds(
    hold: HostJobWriteHold,
    job: Pick<HostJob, "input" | "subjectId">,
  ): boolean {
    return Boolean(job.input.exclusive) && job.subjectId === hold.subjectId;
  }

  /**
   * One start of a top-level write job at a time per machine, across replicas
   * (#Q6816). Taken inside {@link claimLocked}, never around it.
   */
  protected readonly startLocked = $pipeline({
    use: [
      $lock({
        name: (machineId: string) => `host-jobs-write-start:${machineId}`,
        wait: true,
        maxDuration: [30, "seconds"],
      }),
    ],
    handler: async (
      _machineId: string,
      run: () => Promise<boolean>,
    ): Promise<boolean> => run(),
  });

  /**
   * The claim's condition that no write job runs in the job's workspace, on
   * any machine of its project (#E274): read in the same write.
   */
  protected workspaceFree(job: HostJob): ReturnType<typeof sql> {
    const t = this.jobs.table;
    const workspace = job.input.workspace ?? "";
    return sql`NOT EXISTS (SELECT 1 FROM ${t} AS held WHERE held.project_id = ${job.projectId} AND held.status = 'running' AND held.kind = 'agent' AND held.parent_job_id IS NULL AND COALESCE(held.input ->> 'workspace', '') = ${workspace} AND (held.input ->> 'lane' = 'write' OR (held.input ->> 'lane' IS NULL AND held.input -> 'source' ->> 'mode' = 'write')))`;
  }

  /**
   * One claim at a time per project, across replicas (#E274): two
   * machines pumped at the same moment would both read a workspace free.
   */
  protected readonly claimLocked = $pipeline({
    use: [
      $lock({
        name: (projectId: number) => `host-jobs-claim:${projectId}`,
        wait: true,
        maxDuration: [30, "seconds"],
      }),
    ],
    handler: async (
      _projectId: number,
      run: () => Promise<boolean>,
    ): Promise<boolean> => run(),
  });

  /**
   * The condition that a job's project is one the machine serves as Auto
   * or Spare (#E274), read in the query it is part of.
   */
  protected serves(machineId: string): ReturnType<typeof sql> {
    const loans = this.loans.table;
    return sql`${this.jobs.table.projectId} IN (SELECT ${loans.projectId} FROM ${loans} WHERE ${loans.machineId} = ${machineId} AND ${loans.newRuns} <> 'named')`;
  }

  /**
   * More waiting jobs of the shared queue of every project the machine
   * serves as Auto or Spare, oldest first, past the `skip` already read, a
   * page at a time: jobs that do not fit never hide one that does.
   */
  protected async sharedFor(
    machineId: string,
    skip: number,
  ): Promise<HostJob[]> {
    const out: HostJob[] = [];
    for (let page = 0; page < 20; page++) {
      const rows = await this.jobs.findMany({
        where: {
          and: [this.serves(machineId)],
          status: { eq: "queued" },
          machineId: { isNull: true },
        },
        orderBy: [{ column: "queuedAt", direction: "asc" }],
        limit: HostJobQueueService.PUMP_PAGE,
        offset: skip + page * HostJobQueueService.PUMP_PAGE,
      });
      out.push(...rows);
      if (rows.length < HostJobQueueService.PUMP_PAGE) break;
    }
    return out;
  }

  /**
   * Offers the waiting jobs of these projects' shared queues (all of them
   * when none is named) to every machine that may take them (#E274): after
   * a workspace frees, a New runs value changes, a machine is attached or
   * lent, its inventory changes, a machine goes offline, and on the sweep.
   */
  public async offer(projectIds?: number[]): Promise<void> {
    const waiting = await this.jobs.findMany({
      where: {
        status: { eq: "queued" },
        machineId: { isNull: true },
        ...(projectIds ? { projectId: { inArray: projectIds } } : {}),
      },
      columns: ["projectId"],
      distinct: ["projectId"],
    });
    const offered = new Set<string>();
    for (const { projectId } of waiting) {
      const snap = await this.placement.snapshot(projectId);
      for (const host of snap.hosts) {
        if (host.newRuns === "named" || offered.has(host.machine.id)) continue;
        if (!this.machineService.isOnline(host.machine)) continue;
        offered.add(host.machine.id);
        await this.pump(host.machine.id, undefined, { relay: false }).catch(
          (error) =>
            this.log.warn("The shared queue was not offered to a machine", {
              machineId: host.machine.id,
              error,
            }),
        );
      }
    }
  }

  /**
   * Sends a job a machine took from the shared queue back to it, unbound
   * (#E274): its machine answered busy, its pull failed, or it did not
   * fit after all. `busyOn` keeps that machine from being offered it again
   * until one of its jobs ends or the sweep passes.
   */
  public async unbind(
    job: HostJob,
    options?: { busyOn?: string; reason?: string },
  ): Promise<boolean> {
    const moved = await this.state.transition(
      job,
      {
        status: "queued",
        machineId: null,
        commandId: null,
        startedAt: null,
        ...(options?.busyOn
          ? { busyAt: this.state.now(), busyOn: options.busyOn }
          : { busyAt: null, busyOn: null }),
        ...(options?.reason ? { reason: options.reason.slice(0, 2000) } : {}),
      },
      [job.status],
      job.machineId ? { machineId: job.machineId } : undefined,
    );
    if (moved) {
      this.log.info("Host job returned to the shared queue", {
        jobId: job.id,
        machineId: job.machineId,
      });
    }
    return moved;
  }

  /**
   * Sends back to the shared queue the jobs a machine took from it and has
   * not picked up while its link has been closed a minute (#E274), then
   * offers every waiting job: an Auto machine gone offline may leave room
   * to a Spare one. The minute job runs it.
   */
  public async tendShared(): Promise<number> {
    const unclaimed = await this.jobs.findMany({
      where: {
        status: { eq: "running" },
        shared: { eq: true },
        startedAt: { isNull: true },
        commandId: { isNotNull: true },
        machineId: { isNotNull: true },
      },
    });
    let returned = 0;
    if (unclaimed.length) {
      const now = this.dateTime.nowMillis();
      const rows = await this.machines.findMany({
        where: {
          id: {
            inArray: [...new Set(unclaimed.map((job) => job.machineId!))],
          },
        },
      });
      for (const job of unclaimed) {
        const machine = rows.find((it) => it.id === job.machineId);
        if (machine && this.machineService.isOnline(machine, now)) continue;
        const since = machine
          ? Date.parse(this.machineService.offlineSince(machine))
          : 0;
        if (machine && now - since < HostJobQueueService.OFFLINE_RETURN_MS) {
          continue;
        }
        if (await this.requeueShared(job)) returned++;
      }
    }
    await this.offer();
    return returned;
  }

  /**
   * Withdraws the command no machine picked up and puts its job back in the
   * shared queue, both or neither, as a move does (#Q6536).
   */
  protected async requeueShared(job: HostJob): Promise<boolean> {
    const commandId = job.commandId;
    if (!commandId) return false;
    const written = await this.database.transactional(async () => {
      if (
        !(await this.commands.withdraw(
          commandId,
          "Withdrawn: its machine went offline before picking it up, and the job went back to the shared queue",
        ))
      ) {
        return false;
      }
      const rows = await this.jobs.updateMany(
        {
          id: { eq: job.id },
          status: { eq: "running" },
          commandId: { eq: commandId },
        },
        {
          status: "queued",
          machineId: null,
          commandId: null,
          busyAt: null,
          busyOn: null,
        },
      );
      return rows.length > 0;
    });
    if (written) {
      this.log.info("Host job transition", {
        jobId: job.id,
        machineId: job.machineId,
        from: "running",
        to: "queued",
        commandId,
        reason: "its machine went offline before picking it up",
      });
      this.state.announce(job, "queued");
      this.state.announce({ ...job, machineId: undefined }, "queued");
    }
    return written;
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
    if (job.input.exclusive) {
      throw new ConflictError(
        "This job is exclusive: it runs on the machine its pipeline names, and cannot move",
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
    // A landing run carries `resume` and keeps nothing: its worktree is
    // rebuilt every time (#E274).
    if (job.input.source?.resume && !job.input.source.disposable) {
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
            // Moved, it names its machine: no longer the shared queue's.
            { machineId: target.id, busyAt: null, busyOn: null, shared: null },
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
   * Lets the jobs a machine answered busy for be offered again: its own,
   * and those of the shared queue it turned away (#E274).
   */
  public async freeBusy(machineId: string): Promise<void> {
    await this.jobs.updateMany(
      {
        machineId: { eq: machineId },
        status: { eq: "queued" },
        busyAt: { isNotNull: true },
      },
      { busyAt: null },
    );
    await this.jobs.updateMany(
      {
        busyOn: { eq: machineId },
        status: { eq: "queued" },
      },
      { busyAt: null, busyOn: null },
    );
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
          busyOn: null,
          shared: null,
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
   * Freezes the project's jobs, or unfreezes them (#Q4917). The queued ones
   * are cancelled, then those sent to a machine that has not picked them up
   * (#Q6539): an offline one would start them once it is back. In that order,
   * or the slot such a job frees would go to the next one of the queue.
   *
   * Unfreezing says so once (`host:jobs:unfrozen`, #Q6858), for what could
   * not start meanwhile.
   */
  public async freeze(
    projectId: number,
    frozen: boolean,
    by?: string,
  ): Promise<{ frozenAt?: string; cancelled: number }> {
    if (!frozen) {
      const unfrozen = await this.projects.updateMany(
        { id: { eq: projectId }, jobsFrozenAt: { isNotNull: true } },
        { jobsFrozenAt: null as never },
      );
      if (unfrozen.length > 0) {
        await this.alepha.events.emit(
          "host:jobs:unfrozen",
          { projectId },
          { catch: true },
        );
      }
      return { cancelled: 0 };
    }
    const frozenAt =
      (await this.frozenAt(projectId)) ?? this.dateTime.nowISOString();
    await this.projects.updateById(projectId, { jobsFrozenAt: frozenAt });
    const open = await this.jobs.findMany({
      where: {
        projectId: { eq: projectId },
        status: { inArray: ["queued", "running"] },
      },
    });
    const mine = open.filter((job) => job.kind !== "ci");
    let cancelled = 0;
    // The queued ones first: none may take the place a cancelled one leaves.
    for (const job of mine.filter((it) => it.status === "queued")) {
      if (await this.cancelUnclaimed(job.id, by)) cancelled++;
    }
    for (const job of mine.filter((it) =>
      HostJobStateService.awaitsMachine(it),
    )) {
      if (await this.cancelUnclaimed(job.id, by)) cancelled++;
    }
    return { frozenAt, cancelled };
  }

  /**
   * Cancels a job only while its machine has not picked it up: one that
   * started meanwhile keeps running. One that moved between the read and the
   * cancel is read again: sent to its machine, or back in the shared queue
   * because that machine answered busy or went offline (#Q6777). A busy
   * answer ends the command, then moves the job: read between the two, the
   * job is given {@link REQUEUE_WAIT_MS} to move. Whether it was cancelled.
   */
  protected async cancelUnclaimed(
    jobId: string,
    by?: string,
    attempts = 5,
  ): Promise<boolean> {
    try {
      const job = await this.cancel(jobId, by, { unlessStarted: true });
      return job.status === "cancelled";
    } catch (error) {
      if (!(error instanceof ConflictError)) throw error;
      if (attempts <= 1) return false;
      const now = await this.state.getRow(jobId);
      if (now.status !== "queued") {
        if (!HostJobStateService.awaitsMachine(now)) return false;
        if (await this.commandEnded(now)) {
          await this.dateTime.wait(HostJobQueueService.REQUEUE_WAIT_MS);
        }
      }
      return this.cancelUnclaimed(jobId, by, attempts - 1);
    }
  }

  /**
   * Whether the command a job rides on is over, the job not moved yet.
   */
  protected async commandEnded(job: HostJob): Promise<boolean> {
    if (!job.commandId) return false;
    const command = await this.commandRows.findOne({
      where: { id: { eq: job.commandId } },
    });
    return command?.status === "done" || command?.status === "failed";
  }

  /**
   * The machine's Bay restarted or upgraded, or gave up doing so (#Q5290),
   * or a Bay said `hello` (#Q5313): what it acked busy meanwhile may start
   * now, and the queue it held back is offered.
   */
  public async resume(machineId: string): Promise<void> {
    await this.freeBusy(machineId);
    await this.pump(machineId).catch((error) =>
      this.log.warn("The queue a Bay restart held back was not offered", {
        machineId,
        error,
      }),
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
