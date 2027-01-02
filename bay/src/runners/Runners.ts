import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { join } from "node:path";

import {
  type MachineAckFrame,
  type MachineJobOutcome,
  machineJobCancelPayloadSchema,
  machineJobMessagePayloadSchema,
  machineJobWorkspaceRemovePayloadSchema,
} from "@lore/core/machine";
import { AlephaError, $env, $hook, $inject, z } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";

import { DockerClient } from "../apps/DockerClient.ts";
import { ConfigStore } from "../config/ConfigStore.ts";
import { StateStore } from "../config/StateStore.ts";
import { ControlRefusal, ControlServer } from "../control/ControlServer.ts";
import { AtomicFileWriter } from "../core/AtomicFileWriter.ts";
import { BayDocs } from "../core/BayDocs.ts";
import { BayDaemon } from "../daemon/BayDaemon.ts";
import { Ledger, LedgerBusy } from "../daemon/Ledger.ts";
import { BusyError } from "../errors/BayErrors.ts";
import {
  type JobGitHub,
  type JobLane,
  type JobSpec,
  JobSpecError,
  laneOf,
  parseJobSpec,
} from "../helpers/jobSpec.ts";
import { LoreCommands } from "../link/LoreCommands.ts";
import { MachineInventory } from "../link/MachineInventory.ts";
import { type CommandContext, MachineLink } from "../link/MachineLink.ts";
import { AgentRunner, type RunJob, type RunOutcome } from "./AgentRunner.ts";
import { CiDispatcher } from "./CiDispatcher.ts";
import { GitCli } from "./GitCli.ts";
import { JobCgroups } from "./JobCgroups.ts";
import { IdleError, JobInput } from "./JobInput.ts";
import { JobLog } from "./JobLog.ts";
import { JobTemps } from "./JobTemps.ts";
import { type JobsUser, type JobTemp, ProcessRunner } from "./ProcessRunner.ts";
import { StreamRedactor } from "./redact.ts";
import { ToolProbes } from "./ToolProbes.ts";
import { Workspaces } from "./Workspaces.ts";

/**
 * What runs one kind of job. The agent runner runs `agent` and `check`; a
 * later kind (a CI step) registers its own with {@link Runners.dispatcher},
 * and shares the lanes, the log, the outcome and the acks.
 */
export interface JobDispatcher {
  kinds: string[];
  run(job: RunJob): Promise<RunOutcome>;
}

interface Running {
  lane: JobLane;
  controller: AbortController;
  input: JobInput;
  /**
   * Settles once a stop is written to the job's spool (#Q5220): what
   * {@link Runners.stopAll} waits on.
   */
  stopped: Promise<void>;
  /**
   * Parent `job-run` command id when this child CI job inherited its parent's
   * `write` slot (#Q5505).
   */
  inheritedFrom?: string;
  /**
   * It has the whole write lane: no other top-level write job starts while
   * it runs (Lore #Q6816).
   */
  exclusive?: boolean;
}

/**
 * The runners module: one-shot jobs Lore sends a machine, an agent CLI run
 * on a prompt in a workspace, outside any deploy's mutex.
 *
 * There is no sandbox. What bounds a job: `runners:enabled`, off by
 * default; three lanes with their own limits (`runners:concurrency`), a job
 * that changes code (write, 1), one that reads it or takes none (read, 8),
 * a chat (chat, 4), so a reader never waits behind a writer; one write job
 * per workspace; the spec validated before anything runs, and the command
 * line built here; a deadline and a cancel that kill the process group.
 *
 * A job's log is spooled under Bay's data and streamed as `log` frames; its
 * outcome is uploaded as the command's result before the terminal ack, and
 * kept, so a redelivered `job-run` or a late `job-cancel` gets it again. A
 * spool with no outcome when Bay starts is a job a restart killed: it is
 * reported failed on the next welcome, its log first.
 */
export class Runners {
  /** How long a stop waits on the jobs' notes, at most (#Q5220). */
  public static readonly STOP_MILLIS = 10_000;

  /** Maximum concurrent child CI jobs a single parent write job may spawn (#Q5731). */
  public static readonly MAX_CHILDREN_PER_PARENT = 4;

  /**
   * The step a job its machine lost ends on (#Q5216): failed, never
   * cancelled, which reads as a person's decision. Its reason starts with
   * `lost:`, which Lore continues once.
   */
  public static readonly STEP_LOST = "lost";

  public static readonly LOST_JOB_REASON =
    "lost: bay restarted while this job ran, and its agent did not survive it; the job's branch and workspace are kept as the agent left them";

  public static readonly UNKNOWN_JOB_REASON =
    "lost: this bay runs no such job: it restarted since the job started, or never started it";

  public static readonly STOPPED_JOB_NOTE =
    "bay is stopping: the job's process group was killed, and the next bay reports it";

  /** The abort reason of a job whose Bay is stopping. */
  protected static readonly STOPPING = "stopping";
  protected static readonly OUTCOMES_KEPT = 500;
  protected static readonly TOOLS_TTL_MILLIS = 10 * 60_000;

  protected readonly log = $logger();
  protected readonly config = $inject(ConfigStore);
  protected readonly daemon = $inject(BayDaemon);
  protected readonly ledger = $inject(Ledger);
  protected readonly link = $inject(MachineLink);
  protected readonly lore = $inject(LoreCommands);
  protected readonly control = $inject(ControlServer);
  protected readonly inventory = $inject(MachineInventory);
  protected readonly state = $inject(StateStore);
  protected readonly files = $inject(AtomicFileWriter);
  protected readonly runner = $inject(ProcessRunner);
  protected readonly workspaces = $inject(Workspaces);
  protected readonly agents = $inject(AgentRunner);
  protected readonly ci = $inject(CiDispatcher);
  protected readonly docker = $inject(DockerClient);
  protected readonly probes = $inject(ToolProbes);
  protected readonly cgroups = $inject(JobCgroups);
  protected readonly temps = $inject(JobTemps);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly env = $env(
    z.object({
      BAY_ALLOW_LOCAL_REPOSITORIES: z.text().optional(),
    }),
  );

  protected readonly running = new Map<string, Running>();
  /** The jobs pulling their spec: not running yet, already taken (#Q5290). */
  protected readonly starting = new Set<string>();
  /**
   * Why this Bay takes no new job: it is about to stop ({@link close}). One
   * reason per closer, so a failed upgrade reopens nothing a restart closed.
   */
  protected readonly closing = new Set<string>();
  protected readonly dispatchers: JobDispatcher[] = [];
  protected dataDir?: string;
  protected lost: string[] = [];
  /** Outcomes of lost jobs the disk refused, which Lore is still told. */
  protected readonly unwritten = new Map<string, MachineJobOutcome>();
  protected tools?: { at: number; path?: string; list: unknown[] };
  protected gcTimer?: ReturnType<typeof setInterval>;
  protected dockerTimer?: ReturnType<typeof setInterval>;
  /** Whether the last inventory said that this machine has Docker. */
  protected dockerSeen?: boolean;
  protected gcInFlight?: Promise<void>;
  protected tempSweep?: Promise<void>;
  /** How often Bay reaps stale job workspaces and read trees (#Q5425). */
  public gcIntervalMs = 60 * 60_000;
  /** How often Bay looks whether Docker came or went (#Q6725). */
  public dockerCheckMs = 60_000;

  protected readonly onConfigure = $hook({
    on: "configure",
    handler: () => {
      this.dispatchers.push({
        kinds: ["agent", "check"],
        run: (job) => this.agents.run(job),
      });
      this.dispatchers.push({
        kinds: ["ci"],
        run: (job) => this.ci.run(job),
      });
      this.daemon.register({
        name: "runners",
        start: ({ paths }) => {
          this.dataDir = paths.dataDir;
          this.temps.setup(paths.dataDir);
          this.tempSweep = this.sweepTemps();
          this.lost = this.recordLostJobs();
          this.cgroups.setup(this.config.current.runners.enabled);
          void this.pruneOrphanCiContainers();
          this.gcTimer = setInterval(
            () => void this.runGc(),
            this.gcIntervalMs,
          );
          this.dockerTimer = setInterval(
            () => void this.reportDockerChange(),
            this.dockerCheckMs,
          );
        },
        stop: () => this.stopAll(),
      });
      this.link.onWelcome(() => this.reportLostJobs());
      this.inventory.register("runners", () => this.inventoryPart());
      this.link.handle("job-run", (command, context) =>
        this.jobRun(command.id, context),
      );
      this.link.handle("job-cancel", async (command, { ack }) => {
        const { jobCommandId } = machineJobCancelPayloadSchema.parse(
          command.payload,
        );
        ack("done", { reason: this.cancel(jobCommandId) });
      });
      this.link.handle("job-message", async (command, { ack }) => {
        const { jobCommandId, message } = machineJobMessagePayloadSchema.parse(
          command.payload,
        );
        const job = this.running.get(jobCommandId);
        if (!job) {
          ack("failed", { reason: "no such job runs on this bay" });
          return;
        }
        job.input.send(message);
        ack("done", { reason: "the message was written to the job's input" });
      });
      this.link.handle("job-workspace-remove", async (command, { ack }) => {
        const { project, workspace } =
          machineJobWorkspaceRemovePayloadSchema.parse(command.payload);
        const removed = await this.workspaces.remove(
          await this.runner.jobsUser(),
          project,
          workspace,
        );
        ack("done", { reason: `removed ${removed} workspace(s)` });
      });
      this.control.route("GET", "/v1/runners/workspaces", async () => ({
        workspaces: this.workspaces.list(await this.runner.jobsUser()),
      }));
      this.control.route(
        "POST",
        "/v1/runners/workspaces/remove",
        async ({ body }) => {
          const { project, workspace } = (body ?? {}) as {
            project?: string;
            workspace?: string;
          };
          if (typeof project !== "string")
            throw new ControlRefusal("project is required");
          try {
            return {
              removed: await this.workspaces.remove(
                await this.runner.jobsUser(),
                project,
                workspace || undefined,
              ),
            };
          } catch (error) {
            throw new ControlRefusal(
              { status: error instanceof BusyError ? 409 : 400 },
              { message: (error as Error).message },
            );
          }
        },
      );
    },
  });

  /** Run another kind of job beside the agent runner's. */
  public dispatcher(dispatcher: JobDispatcher): void {
    this.dispatchers.unshift(dispatcher);
  }

  public runningIds(lane?: JobLane): string[] {
    return [...this.running.entries()]
      .filter(([, job]) => !lane || job.lane === lane)
      .map(([id]) => id)
      .sort();
  }

  public maxChildrenPerParent = Runners.MAX_CHILDREN_PER_PARENT;

  /** Running jobs that consume a slot on `lane` (excludes child CI jobs). */
  protected slotRunningIds(lane: JobLane): string[] {
    return [...this.running.entries()]
      .filter(([, job]) => job.lane === lane && !job.inheritedFrom)
      .map(([id]) => id)
      .sort();
  }

  /**
   * Why a top-level write job cannot start beside what runs now: an exclusive
   * one needs the lane empty, and keeps it until it ends. Called in the same
   * synchronous block as the entry in `running`, so two jobs pulled at once
   * never both pass.
   */
  protected exclusiveRefusal(exclusive: boolean): string | undefined {
    const writing = this.slotRunningIds("write");
    const holder = writing.find((id) => this.running.get(id)?.exclusive);
    if (holder) {
      return `an exclusive job runs on this bay (${holder}): no other job changing code starts until it ends`;
    }
    return exclusive && writing.length > 0
      ? `an exclusive job starts once no job changing code runs on this bay, and ${writing.length} still run(s) (${writing.join(",")})`
      : undefined;
  }

  /** Running child CI jobs currently attached to `parentId`. */
  protected childRunningIds(parentId: string): string[] {
    return [...this.running.entries()]
      .filter(([, job]) => job.inheritedFrom === parentId)
      .map(([id]) => id)
      .sort();
  }

  /**
   * Best-effort startup cleanup of Docker service containers left behind by a
   * crashed Bay (#Q5505). Skips quietly when no Docker socket is present.
   */
  public async pruneOrphanCiContainers(): Promise<number> {
    if (!existsSync(this.docker.socket)) return 0;
    try {
      const ids = await this.docker.listByLabel(DockerClient.CI_JOB_LABEL);
      let removed = 0;
      for (const cid of ids) {
        await this.docker
          .removeContainer(cid, { volumes: true })
          .catch(() => {});
        removed++;
      }
      if (removed > 0) {
        this.log.info("Pruned orphan CI service containers", {
          count: removed,
        });
      }
      return removed;
    } catch {
      return 0;
    }
  }

  /**
   * Every job this Bay holds: running, or still pulling its spec. What a
   * restart or an upgrade checks, since its stop kills them all (#Q5290).
   */
  public activeIds(): string[] {
    return [...new Set([...this.runningIds(), ...this.starting])].sort();
  }

  /**
   * Takes no new job from now on, each `job-run` refused busy with `reason`
   * so Lore queues it again (#Q5290): called by a restart or an upgrade the
   * moment it decides to stop this Bay, so no job slips in between its
   * check and its stop. {@link reopen} undoes it when the stop does not
   * happen.
   */
  public close(reason: string): void {
    this.closing.add(reason);
  }

  /** Why this Bay takes no new job, while a restart or an upgrade runs. */
  public get closedFor(): string | undefined {
    return this.closing.values().next().value;
  }

  /**
   * Takes jobs again, as far as `reason`'s closer goes: the restart or the
   * upgrade that closed it with that reason failed.
   */
  public reopen(reason: string): void {
    this.closing.delete(reason);
  }

  protected get root(): string {
    if (!this.dataDir)
      throw new AlephaError("the runners module has not started");
    return this.dataDir;
  }

  protected laneLimit(lane: JobLane): number {
    return this.config.current.runners.concurrency[lane];
  }

  protected async jobRun(
    id: string,
    { api, ack }: CommandContext,
  ): Promise<void | "deferred"> {
    const prior = this.outcome(id);
    if (prior) {
      await this.drain(id, 10_000);
      this.settle(id, prior);
      return;
    }
    const config = this.config.current;
    if (!config.runners.enabled) {
      ack("failed", {
        reason: "this machine runs no jobs: runners:enabled is off",
      });
      return;
    }
    const closed = this.closedFor;
    if (closed) {
      ack("failed", { step: GitCli.STEP_BUSY, reason: closed });
      return;
    }
    let spec: JobSpec;
    this.starting.add(id);
    try {
      ack("running", { step: "pulling" });
      const raw = await api.machineJob({ params: { id } });
      spec = parseJobSpec(raw, config.lore.url ?? "", {
        allowLocalRepositories: this.env.BAY_ALLOW_LOCAL_REPOSITORIES === "1",
      });
    } catch (error) {
      this.starting.delete(id);
      if (!(error instanceof JobSpecError)) {
        // What Lore answered (#Q5141), or the network error with no
        // status: a 404 here is a command Lore does not hold open, which a
        // stale read once made of a live job.
        this.log.warn("The job's pull failed", {
          id,
          route: "machineJob",
          status: (error as { status?: number }).status,
          message: ProcessRunner.cut((error as Error).message, 400),
        });
      }
      ack("failed", {
        step: error instanceof JobSpecError ? "validating" : "pulling",
        reason: ProcessRunner.cut((error as Error).message, 2000),
      });
      return;
    }
    this.starting.delete(id);
    const closedSince = this.closedFor;
    if (closedSince) {
      ack("failed", { step: GitCli.STEP_BUSY, reason: closedSince });
      return;
    }
    const lane = laneOf(spec);
    let inheritedFrom: string | undefined;
    if (spec.kind === "ci" && spec.parentCommandId) {
      const parent = this.running.get(spec.parentCommandId);
      if (!parent || parent.lane !== "write" || parent.inheritedFrom) {
        ack("failed", {
          step: "validating",
          reason: `parent job ${spec.parentCommandId} is not actively running on this machine's write lane`,
        });
        return;
      }
      const children = this.childRunningIds(spec.parentCommandId);
      if (children.length >= this.maxChildrenPerParent) {
        ack("failed", {
          step: GitCli.STEP_BUSY,
          reason: `parent job ${spec.parentCommandId} already runs ${this.maxChildrenPerParent} child CI job(s) (${children.join(",")})`,
        });
        return;
      }
      inheritedFrom = spec.parentCommandId;
    }
    const exclusive = spec.kind === "ci" && spec.exclusive === true;
    if (lane === "write" && !inheritedFrom) {
      const refusal = this.exclusiveRefusal(exclusive);
      if (refusal) {
        ack("failed", { step: GitCli.STEP_BUSY, reason: refusal });
        return;
      }
    }
    const limit = this.laneLimit(lane);
    if (!inheritedFrom && this.slotRunningIds(lane).length >= limit) {
      const what =
        lane === "write"
          ? "changing code"
          : lane === "chat"
            ? "for chat"
            : "that change no code";
      ack("failed", {
        step: GitCli.STEP_BUSY,
        reason: `this bay already runs ${limit} job(s) ${what} (${this.slotRunningIds(lane).join(",")}), its limit: bay set runners:concurrency:${lane} raises it`,
      });
      return;
    }
    // A write-lane job changes code: an upgrade waits for it, and one under
    // way refuses it (#Q5301). A read or a chat job is stopped by an
    // upgrade and reported lost on the next start.
    let ended = () => {};
    if (lane === "write") {
      try {
        ended = this.ledger.begin(`job ${id}`);
      } catch (error) {
        if (!(error instanceof LedgerBusy)) throw error;
        ack("failed", { step: GitCli.STEP_BUSY, reason: error.message });
        return;
      }
    }
    const controller = new AbortController();
    const input = new JobInput();
    const { promise: stopped, resolve: written } =
      Promise.withResolvers<void>();
    this.running.set(id, {
      lane,
      controller,
      input,
      stopped,
      ...(inheritedFrom ? { inheritedFrom } : {}),
      ...(exclusive ? { exclusive } : {}),
    });
    const deadline = setTimeout(
      () => controller.abort("timeout"),
      spec.timeoutSeconds * 1000,
    );
    const dir = JobLog.dir(this.root, id);
    let log: JobLog;
    try {
      rmSync(dir, { recursive: true, force: true });
      log = new JobLog(id, dir);
    } catch (error) {
      // A leaked entry would refuse every upgrade until Bay restarts.
      clearTimeout(deadline);
      this.running.delete(id);
      ended();
      throw error;
    }
    const secrets = this.secretsOf(spec);
    log.redact(secrets);
    const streamer = setInterval(() => this.flush(log), JobLog.FLUSH_MILLIS);
    ack("running", { step: "running" });

    let outcome: RunOutcome = {};
    let runError: unknown;
    let user: JobsUser | undefined;
    let temp: JobTemp | undefined;
    try {
      const dispatcher = this.dispatchers.find((d) =>
        d.kinds.includes(spec.kind),
      );
      if (!dispatcher)
        throw new AlephaError(
          `this bay runs no ${spec.kind} job; ${BayDocs.seeDocs("lore-connector#turning-jobs-on")}`,
        );
      user = await this.runner.jobsUser();
      temp = await this.temps.create(user, id);
      outcome = await dispatcher.run({
        id,
        temp,
        spec,
        log,
        secrets,
        input,
        signal: controller.signal,
        dataDir: this.root,
        renewGitHub: () => this.renewGitHub(api, id),
        onPrepared: ({ commit, ref }) => {
          if (commit || ref) {
            ack("running", {
              step: "running",
              ...(commit ? { commit } : {}),
              ...(ref ? { ref } : {}),
            });
          }
        },
      });
    } catch (error) {
      runError = error;
    } finally {
      clearTimeout(deadline);
      clearInterval(streamer);
      this.running.delete(id);
      for (const [, child] of this.running) {
        if (child.inheritedFrom === id) {
          child.controller.abort("cancel");
        }
      }
      ended();
      // Not waited for: a folder of many files takes a while to go, and the
      // job's outcome is known. A stopping Bay leaves it to the next one.
      if (user && temp && controller.signal.reason !== Runners.STOPPING) {
        void this.temps.remove(user, temp);
      }
    }

    if (controller.signal.reason === Runners.STOPPING) {
      // Bay is going away (#Q5211): an outcome recorded now would never
      // reach Lore, since the link closes with it, and a recorded one hides
      // the job from the next start's lost jobs. The spool is left as it
      // is, and the next Bay reports the job failed, its log first.
      try {
        log.note(Runners.STOPPED_JOB_NOTE);
      } finally {
        written();
      }
      // Deferred: the link, still up while the stop waits on this note,
      // must not answer the command `done` for it.
      return "deferred";
    }
    written();

    const result = this.classify(
      spec,
      controller.signal,
      outcome,
      runError,
      log,
      secrets,
    );
    if (
      result.status !== "done" &&
      outcome.exitCode === undefined &&
      result.reason
    ) {
      log.note(result.reason);
    }
    this.record(id, result);
    await this.lore.uploadOutcome(api, id, result, "a job's outcome");
    await this.drain(id, 5_000, log);
    this.settle(id, result);
  }

  protected secretsOf(spec: JobSpec): string[] {
    const list: string[] = [];
    if (spec.kind === "ci") {
      if (spec.secrets) list.push(...Object.values(spec.secrets));
    } else {
      if (spec.agentAccount?.value) list.push(spec.agentAccount.value);
      if (spec.runKey) list.push(spec.runKey);
    }
    if (spec.github?.token) list.push(spec.github.token);
    return list.filter((s) => s.length > 0);
  }

  /** The terminal status of a run: a cancel, a deadline, an idle kill, a refusal or the exit. */
  protected classify(
    spec: JobSpec,
    signal: AbortSignal,
    outcome: RunOutcome,
    runError: unknown,
    log: JobLog,
    secret?: string | string[],
  ): MachineJobOutcome {
    const result: MachineJobOutcome = { status: "failed" };
    if (outcome.exitCode !== undefined) result.exitCode = outcome.exitCode;
    if (outcome.killedBy) result.killedBy = outcome.killedBy;
    if (outcome.commit) result.commit = outcome.commit;
    if (outcome.warning)
      result.warning = ProcessRunner.cut(
        StreamRedactor.redactString(outcome.warning, secret),
        2000,
      );
    if (outcome.totals) result.totals = outcome.totals;
    if (outcome.ciSteps) result.ciSteps = outcome.ciSteps;
    if (outcome.result !== undefined) {
      const reply = StreamRedactor.redactString(outcome.result, secret);
      const max = 512 * 1024;
      result.result = reply.length > max ? reply.slice(0, max) : reply;
      if (reply.length > max) result.resultTruncated = true;
    }
    const error = runError instanceof Error ? runError : outcome.error;
    if (signal.aborted && signal.reason === "cancel") {
      result.status = "cancelled";
      result.reason = "cancelled by a job-cancel; the process group was killed";
    } else if (signal.aborted && signal.reason === "timeout") {
      result.status = "timed_out";
      result.reason = `the job ran past its ${spec.timeoutSeconds} s timeout; the process group was killed`;
    } else if (error instanceof IdleError) {
      result.status = "timed_out";
      result.reason = error.message;
    } else if (error) {
      result.reason = error.message;
      if (error instanceof BusyError) result.step = GitCli.STEP_BUSY;
    } else if (outcome.exitCode === 0) {
      result.status = "done";
    } else if (spec.kind === "ci") {
      const failedStep = outcome.ciSteps?.find((s) => s.status === "failed");
      result.reason = failedStep
        ? `CI step "${failedStep.name}" failed with status ${outcome.exitCode ?? "unknown"}`
        : `CI job failed with status ${outcome.exitCode ?? "unknown"}`;
      const detail = outcome.errorResult?.trim() || log.stderrTail(400).trim();
      if (detail) result.reason += `: ${ProcessRunner.cut(detail, 400)}`;
    } else {
      result.reason = `the agent exited with status ${outcome.exitCode ?? "unknown"}`;
      const detail = outcome.errorResult?.trim() || log.stderrTail(400).trim();
      if (detail) result.reason += `: ${ProcessRunner.cut(detail, 400)}`;
    }
    if (result.reason)
      result.reason = ProcessRunner.cut(
        StreamRedactor.redactString(result.reason, secret),
        2000,
      );
    return result;
  }

  /** The ack a job's outcome ends on: done, or failed saying how. */
  protected settle(id: string, outcome: MachineJobOutcome): void {
    const frame: MachineAckFrame = {
      type: "ack",
      id,
      status: outcome.status === "done" ? "done" : "failed",
    };
    if (outcome.status !== "done") {
      frame.step =
        outcome.step ??
        (outcome.status === "failed" ? undefined : outcome.status);
      if (outcome.reason) frame.reason = outcome.reason;
      if (outcome.killedBy) frame.killedBy = outcome.killedBy;
    }
    if (!frame.step) delete frame.step;
    this.link.settle(frame, "job-run");
  }

  /**
   * Stop a running job, or answer for one that is not: a job that ended is
   * acknowledged again, and one this Bay never ran is reported lost
   * (#Q5216): failed, its step `lost`, never cancelled, since no person
   * stopped it here.
   */
  public cancel(jobId: string): string {
    const job = this.running.get(jobId);
    if (job) {
      job.controller.abort("cancel");
      return "the job's process group is being killed";
    }
    const prior = this.outcome(jobId);
    if (prior) {
      this.settle(jobId, prior);
      return `the job had already ended (${prior.status})`;
    }
    const lost: MachineJobOutcome = {
      status: "failed",
      step: Runners.STEP_LOST,
      reason: Runners.UNKNOWN_JOB_REASON,
    };
    this.record(jobId, lost);
    this.settle(jobId, lost);
    return "no such job runs on this bay; it is reported lost";
  }

  protected async renewGitHub(
    api: CommandContext["api"],
    id: string,
  ): Promise<JobGitHub> {
    const token = await api.machineGitToken({ params: { id } });
    return {
      token: token.token,
      expiresAt: token.expiresAt ?? "",
      botName: token.botName,
      botEmail: token.botEmail,
      ...(token.provider !== "github"
        ? {
            provider: token.provider as "gitlab" | "lore",
            host: token.host,
            username: token.username,
          }
        : {}),
    };
  }

  protected flush(log: JobLog, final = false): boolean {
    return log.flush(
      (frame) => this.link.sendLive(frame),
      this.link.generation,
      final,
    );
  }

  /**
   * Send what is left of a job's log for up to `wait`, and remove the spool
   * once all of it went: one that could not drain stays, replayed before the
   * outcome is acked again.
   */
  protected async drain(
    id: string,
    wait: number,
    open?: JobLog,
  ): Promise<void> {
    const dir = JobLog.dir(this.root, id);
    let log = open;
    if (!log) {
      try {
        statSync(dir);
      } catch {
        return;
      }
      log = new JobLog(id, dir);
    }
    const until = this.dateTime.nowMillis() + wait;
    for (;;) {
      if (!this.flush(log, true)) {
        log.remove();
        return;
      }
      if (this.dateTime.nowMillis() > until) return;
      await this.dateTime.wait(100);
    }
  }

  protected outcomesDir(): string {
    return join(this.root, "runners", "outcomes");
  }

  protected outcome(id: string): MachineJobOutcome | undefined {
    try {
      return JSON.parse(
        readFileSync(join(this.outcomesDir(), `${id}.json`), "utf8"),
      );
    } catch {
      return this.unwritten.get(id);
    }
  }

  protected record(id: string, outcome: MachineJobOutcome): void {
    const dir = this.outcomesDir();
    this.files.writeJsonSync(join(dir, `${id}.json`), outcome, {
      mode: 0o600,
    });
    const files = readdirSync(dir)
      .map((name) => ({ name, at: statSync(join(dir, name)).mtimeMs }))
      .sort((a, b) => a.at - b.at);
    for (const old of files.slice(
      0,
      Math.max(0, files.length - Runners.OUTCOMES_KEPT),
    )) {
      rmSync(join(dir, old.name), { force: true });
    }
  }

  /** Spools with no outcome when Bay starts: jobs a restart killed. */
  public recordLostJobs(): string[] {
    let entries: string[];
    try {
      entries = readdirSync(join(this.root, "jobs"));
    } catch {
      return [];
    }
    const lost = entries
      .filter((id) => !this.outcome(id))
      .map((id) => ({ id, at: statSync(JobLog.dir(this.root, id)).mtimeMs }))
      .sort((a, b) => a.at - b.at)
      .map(({ id }) => id);
    for (const id of lost) {
      const outcome: MachineJobOutcome = {
        status: "failed",
        step: Runners.STEP_LOST,
        reason: Runners.LOST_JOB_REASON,
      };
      try {
        new JobLog(id, JobLog.dir(this.root, id)).note(Runners.LOST_JOB_REASON);
        this.record(id, outcome);
      } catch (error) {
        // This runs in Bay's start, which a full disk must not stop (#Q6927).
        this.unwritten.set(id, outcome);
        this.log.error("A lost job's outcome could not be written", {
          id,
          error,
        });
      }
      this.log.warn(
        "A job ran when Bay last stopped; reported to Lore as failed",
        { id },
      );
    }
    return lost;
  }

  protected async reportLostJobs(): Promise<void> {
    for (const id of this.lost) {
      const outcome = this.outcome(id);
      if (!outcome) continue;
      await this.drain(id, 10_000);
      this.settle(id, outcome);
    }
    this.lost = [];
  }

  /**
   * Bay is stopping: every job's process group is killed, and none of them
   * records an outcome (#Q5211). A `cancel` here once recorded each as
   * cancelled by a person, whose ack went out on a closing link and was
   * lost, and whose record then kept the next start from reporting the
   * job: Lore read it running for hours.
   */
  protected async stopAll(): Promise<void> {
    if (this.dockerTimer) {
      clearInterval(this.dockerTimer);
      this.dockerTimer = undefined;
    }
    if (this.gcTimer) {
      clearInterval(this.gcTimer);
      this.gcTimer = undefined;
    }
    const jobs = [...this.running.values()];
    for (const job of jobs) job.controller.abort(Runners.STOPPING);
    // The stop resolves once each job's note is in its spool (#Q5220), so
    // the next start reads it: a process group slow to die is not waited
    // for past STOP_MILLIS.
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.all([
        ...jobs.map((job) => job.stopped),
        this.tempSweep,
        this.temps.settled(),
        ...(this.gcInFlight ? [this.gcInFlight.catch(() => {})] : []),
      ]),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, Runners.STOP_MILLIS);
      }),
    ]);
    clearTimeout(timer);
  }

  /** Remove the temp folders of jobs that are gone (#Q6209). */
  protected async sweepTemps(): Promise<void> {
    if (!this.config.current.runners.enabled) return;
    try {
      const removed = await this.temps.sweep(await this.runner.jobsUser());
      if (removed)
        this.log.info("Removed temp folders of ended jobs", { removed });
    } catch (error) {
      this.log.warn("The temp folders of ended jobs could not be removed", {
        error: (error as Error).message,
      });
    }
  }

  /** Run one workspace garbage-collection pass; overlapping ticks skip. */
  public runGc(): Promise<void> {
    if (!this.config.current.runners.enabled || this.gcInFlight) {
      return this.gcInFlight ?? Promise.resolve();
    }
    const pass = (async () => {
      try {
        const user = await this.runner.jobsUser();
        await this.sweepTemps();
        const result = await this.workspaces.gc(user);
        if (result.workspaces.length || result.trees.length) {
          this.log.info("Pruned stale job workspaces", {
            workspaces: result.workspaces.length,
            trees: result.trees.length,
          });
        }
      } catch (error) {
        this.log.warn("Workspace garbage collection failed", {
          error: (error as Error).message,
        });
      } finally {
        this.gcInFlight = undefined;
      }
    })();
    this.gcInFlight = pass;
    return pass;
  }

  /**
   * Sends the inventory again when Docker was installed, started or removed
   * since the last one: Lore holds back the CI jobs with `services` of a
   * machine without it, and the next inventory may be hours away.
   */
  protected async reportDockerChange(): Promise<void> {
    if (this.dockerSeen === undefined || !this.link.connected) return;
    if (existsSync(this.docker.socket) === this.dockerSeen) return;
    await this.inventory
      .send()
      .catch((error) =>
        this.log.warn("Could not send the inventory", { error }),
      );
  }

  /**
   * What Docker is to this machine's jobs (#Q6725): `installed` is enough for
   * a CI job with `services`, which Bay starts itself, and `jobs` says that a
   * job can use Docker too. Nothing when it could not be tried.
   */
  protected async dockerPart(
    user: JobsUser,
  ): Promise<{ docker?: { installed: boolean; jobs: boolean } }> {
    try {
      const reaches = await this.runner.reachesDocker(user);
      this.dockerSeen = reaches !== undefined;
      return {
        docker: { installed: reaches !== undefined, jobs: reaches === true },
      };
    } catch (error) {
      this.log.warn("Could not tell whether jobs reach Docker", {
        error: (error as Error).message,
      });
      return {};
    }
  }

  /** The runners' part of the inventory: who jobs run as, the lanes, the tools. */
  protected async inventoryPart(): Promise<
    Record<string, unknown> | undefined
  > {
    const config = this.config.current.runners;
    if (!config.enabled) return undefined;
    let user: JobsUser;
    try {
      user = await this.runner.jobsUser();
    } catch (error) {
      return { error: (error as Error).message };
    }
    if (
      !this.tools ||
      this.dateTime.nowMillis() - this.tools.at > Runners.TOOLS_TTL_MILLIS ||
      this.tools.path !== config.path
    ) {
      this.tools = {
        at: this.dateTime.nowMillis(),
        path: config.path,
        list: await this.probes.readTools(user),
      };
      // `bay status` and the doctor read what this host can run from here.
      const probed = {
        user: user.name,
        tools: this.tools.list,
        probedAt: new Date(this.tools.at).toISOString(),
      };
      await this.state.update((state) => {
        state.runners = probed;
      });
    }
    return {
      user: user.name,
      asSelf: user.asSelf,
      // The PATH jobs see, host-local: Lore shows it, never sets it (#Q5299).
      ...(config.path ? { path: config.path } : {}),
      running: this.runningIds(),
      lanes: config.concurrency,
      // It takes an exclusive CI job (Lore #Q6816): a Bay that does not say
      // so refuses the field.
      exclusive: true,
      // When Bay deletes a kept worktree: Lore names the day (#Q6478).
      workspaceTtl: config.workspaceTtl,
      ...(await this.dockerPart(user)),
      memory: this.cgroups.status(),
      tools: this.tools.list,
    };
  }
}
