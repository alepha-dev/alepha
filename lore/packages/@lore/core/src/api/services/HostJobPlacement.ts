import { $inject } from "alepha";
import { $repository, sql } from "alepha/orm";

import { type HostJob, hostJobs } from "../entities/hostJobs.ts";
import { machineCommands } from "../entities/machineCommands.ts";
import type { Machine } from "../entities/machines.ts";
import type { MachineNewRuns } from "../schemas/machineNewRunsSchema.ts";
import { AgentHostService } from "./AgentHostService.ts";
import {
  type AgentHostRef,
  HostJobs,
  type HostJobWriteHold,
} from "./HostJobs.ts";
import { HostJobSpecService } from "./HostJobSpecService.ts";
import {
  HostJobStateService,
  type MachineRunners,
} from "./HostJobStateService.ts";
import { MachineService } from "./MachineService.ts";

/**
 * What a job is to the chooser: its project, kind and input, and its parent
 * when it has one.
 */
export type PlacementJob = Pick<HostJob, "projectId" | "kind" | "input"> & {
  parentJobId?: string | null;
  /**
   * The machine that answered busy for it, or did not fit it after all:
   * it waits there until one of that machine's jobs ends (`freeBusy`).
   */
  busyOn?: string | null;
};

/**
 * One machine of a project as the chooser reads it once (#E274): its row,
 * its runners part, its New runs value there, and whether a command that
 * stops its Bay is open.
 */
export interface PlacementHost {
  machine: Machine;
  runners: MachineRunners;
  addedAt: string;
  newRuns: MachineNewRuns;
  stopping: boolean;
}

/**
 * What the chooser reads of a project in one go, then reuses for every job
 * of one pass: its machines, and the jobs running on them or in the
 * project. A pass that places a job adds it to `running`, so the next job
 * sees that slot taken.
 */
export interface PlacementSnapshot {
  projectId: number;
  hosts: PlacementHost[];
  running: Array<
    Pick<HostJob, "machineId" | "projectId" | "kind" | "input" | "parentJobId">
  >;
  /**
   * The machines whose write lane is held (#Q6816), read when the first write
   * job asks.
   */
  holds?: Promise<Map<string, HostJobWriteHold>>;
}

/**
 * One machine against one job (#E274).
 */
export interface HostJobFit {
  machineId: string;
  slug: string;
  label?: string;
  newRuns: MachineNewRuns;
  online: boolean;
  /**
   * The lane's width, its top-level jobs running, and what is left.
   */
  width: number;
  running: number;
  free: number;
  /**
   * The CPU load as the Machines page shows it, a percent.
   */
  cpu?: number;
  addedAt: string;
  /**
   * Why it cannot run this job at all: another machine may.
   */
  refusal?: string;
  /**
   * Why it can run the job, and not now: offline, draining, full.
   */
  waits?: string;
}

/**
 * Where a job with no machine goes (#E274), the one answer the shared
 * queue, the Run dialog, chat and CI ask:
 *
 * 1. the machines that fit: online (the link open now), not draining for an
 *    upgrade, and able to run the job (`machineRefusalOf`);
 * 2. among them the `auto` ones with a free slot in the job's lane, else
 *    the `spare` ones; `named` ones never;
 * 3. the one where the workspace's last job ran, when it is among them;
 * 4. else the smallest share of that lane in use, then the lowest CPU load
 *    (a machine that reports none after those that do), then the oldest
 *    of the project.
 *
 * A machine that runs a job in the job's workspace has no free slot for
 * it, whatever the lane; and a write agent job whose workspace has a write
 * job running anywhere in the project fits nowhere until it ends. Nor has a
 * machine kept for an exclusive CI job a slot for a write job (#Q6816).
 */
export class HostJobPlacement {
  protected readonly jobs = $repository(hostJobs);
  protected readonly commandRows = $repository(machineCommands);
  protected readonly agentHosts = $inject(AgentHostService);
  protected readonly machineService = $inject(MachineService);
  protected readonly specService = $inject(HostJobSpecService);
  protected readonly state = $inject(HostJobStateService);
  protected readonly port = $inject(HostJobs);

  /**
   * The commands that stop a machine's Bay, as `HostJobQueueService`
   * names them: none is given a job while one is open.
   */
  protected static readonly STOPPING_KINDS = ["bay-restart", "upgrade"];

  /**
   * A project's machines as the chooser reads them, without the jobs on
   * them: what a caller that lists them first hands to {@link snapshot}, so
   * they are read once (#Q6841).
   */
  public async hostsOf(projectId: number): Promise<PlacementHost[]> {
    const rows = await this.agentHosts.listWithLoans(projectId);
    const ids = rows.map((row) => row.machine.id);
    const stopping = ids.length
      ? await this.commandRows.findMany({
          where: {
            machineId: { inArray: ids },
            kind: { inArray: HostJobPlacement.STOPPING_KINDS as never[] },
            status: { inArray: ["pending", "sent", "running"] },
          },
          columns: ["machineId"],
        })
      : [];
    const stops = new Set(stopping.map((row) => row.machineId));
    return rows.map((row) => ({
      ...row,
      stopping: stops.has(row.machine.id),
    }));
  }

  /**
   * {@link hostsOf} as `HostJobs.agentHosts` answers them.
   */
  public refsOf(projectId: number, hosts: PlacementHost[]): AgentHostRef[] {
    return hosts.map((host) =>
      this.agentHosts.refOf(projectId, host, host.stopping),
    );
  }

  /**
   * Reads a project's machines, unless the caller holds them, and the jobs
   * that hold their slots.
   */
  public async snapshot(
    projectId: number,
    read?: PlacementHost[],
  ): Promise<PlacementSnapshot> {
    const hosts = read ?? (await this.hostsOf(projectId));
    const ids = hosts.map((host) => host.machine.id);
    const running = await this.jobs.findMany({
      where: {
        status: { eq: "running" },
        ...(ids.length
          ? {
              or: [
                { machineId: { inArray: ids } },
                { projectId: { eq: projectId } },
              ],
            }
          : { projectId: { eq: projectId } }),
      },
      columns: ["machineId", "projectId", "kind", "input", "parentJobId"],
    });
    return { projectId, hosts, running };
  }

  /**
   * Each of the project's machines against the job, in the order the
   * chooser would take them.
   */
  public async survey(
    job: PlacementJob,
    snapshot?: PlacementSnapshot,
  ): Promise<HostJobFit[]> {
    const snap = snapshot ?? (await this.snapshot(job.projectId));
    const lane = this.state.lane(job);
    const workspace = job.input.workspace ?? "";
    if (lane === "write" && !job.parentJobId) {
      snap.holds ??= this.port.writeHolds(
        snap.hosts.map((it) => it.machine.id),
      );
    }
    const holds =
      lane === "write" && !job.parentJobId ? await snap.holds : undefined;
    // A write job holds its workspace in the whole project: no other
    // top-level agent job of that workspace starts anywhere meanwhile.
    const heldInProject =
      job.kind === "agent" &&
      !job.parentJobId &&
      snap.running.some(
        (it) =>
          it.projectId === job.projectId &&
          HostJobPlacement.locks(it) &&
          (it.input.workspace ?? "") === workspace,
      );
    const fits: HostJobFit[] = [];
    for (const host of snap.hosts) {
      const { machine, runners } = host;
      const onMachine = snap.running.filter(
        (it) => it.machineId === machine.id && !it.parentJobId,
      );
      const width = Math.max(0, runners.lanes?.[lane] ?? 1);
      const inLane = onMachine.filter((it) => this.state.lane(it) === lane);
      // An exclusive job has the whole lane (#Q6816).
      const running = inLane.some((it) => it.input.exclusive)
        ? width
        : inLane.length;
      const sameWorkspace =
        job.kind === "agent" &&
        onMachine.some(
          (it) =>
            it.projectId === job.projectId &&
            it.kind === "agent" &&
            (it.input.workspace ?? "") === workspace,
        );
      const online = this.machineService.isOnline(machine);
      const hold = holds?.get(machine.id);
      const refusal =
        width === 0
          ? `Machine "${machine.slug}" has no ${lane} lane`
          : await this.specService
              .machineRefusalOf(runners, job, machine, { strict: true })
              .catch((error) =>
                error instanceof Error ? error.message : String(error),
              );
      const waits = refusal
        ? undefined
        : !online
          ? `Machine "${machine.slug}" is offline`
          : job.busyOn === machine.id
            ? `Machine "${machine.slug}" answered busy`
            : machine.pendingUpgradeVersion || host.stopping
              ? `Machine "${machine.slug}" is upgrading`
              : heldInProject
                ? "A write job runs in its workspace"
                : sameWorkspace
                  ? `Machine "${machine.slug}" runs a job in its workspace`
                  : hold
                    ? HostJobs.heldReason(machine.slug, hold)
                    : running >= width
                      ? `Machine "${machine.slug}" has no free ${lane} slot`
                      : undefined;
      const cpu = HostJobPlacement.cpuOf(machine);
      fits.push({
        machineId: machine.id,
        slug: machine.slug,
        ...(machine.label ? { label: machine.label } : {}),
        newRuns: host.newRuns,
        online,
        width,
        running,
        free: Math.max(0, width - running),
        ...(cpu === undefined ? {} : { cpu }),
        addedAt: host.addedAt,
        ...(refusal ? { refusal } : {}),
        ...(waits ? { waits } : {}),
      });
    }
    return fits.sort((a, b) => HostJobPlacement.lessBusy(a, b));
  }

  /**
   * The machine a job with no machine goes to now, or none when it waits;
   * with the survey it was chosen from.
   */
  public async choose(
    job: PlacementJob,
    snapshot?: PlacementSnapshot,
    known?: { fits?: HostJobFit[]; last?: string | null },
  ): Promise<{ machineId?: string; fits: HostJobFit[] }> {
    const fits = known?.fits ?? (await this.survey(job, snapshot));
    const tier = HostJobPlacement.readyTier(fits);
    if (!tier.length) return { fits };
    const last =
      known && "last" in known
        ? known.last
        : job.kind === "agent"
          ? await this.lastMachineOf(job.projectId, job.input.workspace)
          : undefined;
    const chosen = tier.find((it) => it.machineId === last) ?? tier[0]!;
    return { machineId: chosen.machineId, fits };
  }

  /**
   * The machines that may take a job now, least busy first: the ready Auto
   * ones, else the ready Spare ones, never By name ones. Ready is neither
   * refused nor waiting. CI reads it too, with fits of its own.
   */
  public static readyTier(fits: HostJobFit[]): HostJobFit[] {
    const ready = (newRuns: MachineNewRuns) =>
      fits
        .filter((it) => it.newRuns === newRuns && !it.refusal && !it.waits)
        .sort((a, b) => HostJobPlacement.lessBusy(a, b));
    const auto = ready("auto");
    return auto.length ? auto : ready("spare");
  }

  /**
   * Why no Auto or Spare machine could ever run the job, one line per
   * machine, or undefined when one could, now or later.
   */
  public static never(fits: HostJobFit[]): string | undefined {
    const pool = fits.filter((it) => it.newRuns !== "named");
    if (pool.some((it) => !it.refusal)) return undefined;
    if (!pool.length) {
      return "No machine of this project takes runs that name none: set one to auto or spare, or name a machine";
    }
    return `No machine can run this job: ${pool
      .map((it) => it.refusal)
      .join("; ")}`;
  }

  /**
   * Why a job with no machine waits, from its survey.
   */
  public static waitReason(fits: HostJobFit[]): string {
    const pool = fits.filter((it) => it.newRuns !== "named" && !it.refusal);
    if (!pool.length) {
      return HostJobPlacement.never(fits) ?? "No machine can run it";
    }
    const reasons = [...new Set(pool.map((it) => it.waits).filter(Boolean))];
    return reasons.length
      ? `Waits for a free machine: ${reasons.join("; ")}`
      : "Waits for a free machine";
  }

  /**
   * The machine where the workspace's last job ran, the newest first.
   */
  public async lastMachineOf(
    projectId: number,
    workspace: string | undefined,
  ): Promise<string | undefined> {
    const row = await this.lastJobOf(projectId, workspace);
    return row?.machineId ?? undefined;
  }

  /**
   * The workspace's last agent job that ran on a machine: its machine and
   * the warning it ended with, the one that says unpushed work was kept.
   */
  public async lastJobOf(
    projectId: number,
    workspace: string | undefined,
  ): Promise<Pick<HostJob, "machineId" | "warning" | "status"> | undefined> {
    const rows = await this.jobs.findMany({
      where: {
        and: [
          {
            projectId: { eq: projectId },
            kind: { eq: "agent" as const },
            machineId: { isNotNull: true as const },
            parentJobId: { isNull: true as const },
          },
          workspace
            ? sql`${this.jobs.table.input} ->> 'workspace' = ${workspace}`
            : sql`${this.jobs.table.input} ->> 'workspace' IS NULL`,
        ],
      },
      columns: ["machineId", "warning", "status"],
      orderBy: [{ column: "queuedAt", direction: "desc" }],
      limit: 1,
    });
    return rows[0];
  }

  /**
   * Whether a job takes its workspace's lock: a top-level write agent job.
   */
  public static locks(
    job: Pick<HostJob, "kind" | "input"> & { parentJobId?: string | null },
  ): boolean {
    return (
      job.kind === "agent" &&
      !job.parentJobId &&
      HostJobStateService.laneOf(job) === "write"
    );
  }

  /**
   * The CPU load as the Load column reads it: `cpu.percent` where reported,
   * else the 1-minute load per core as a percent.
   */
  public static cpuOf(machine: Machine): number | undefined {
    const g = machine.gauges;
    if (!g) return undefined;
    const num = (key: string) =>
      typeof g[key] === "number" && Number.isFinite(g[key])
        ? g[key]
        : undefined;
    const percent = num("cpu.percent");
    if (percent !== undefined) return percent;
    const load = num("load.1");
    const count = num("cpu.count");
    return load !== undefined && count ? (load / count) * 100 : undefined;
  }

  /**
   * The order machines are taken in: the smallest share of the lane in
   * use, then the lowest CPU load (none reported last), then the oldest.
   */
  public static lessBusy(a: HostJobFit, b: HostJobFit): number {
    const share = (it: HostJobFit) =>
      it.width > 0 ? it.running / it.width : 2;
    if (share(a) !== share(b)) return share(a) - share(b);
    if (a.cpu !== b.cpu) {
      if (a.cpu === undefined) return 1;
      if (b.cpu === undefined) return -1;
      return a.cpu - b.cpu;
    }
    return (Date.parse(a.addedAt) || 0) - (Date.parse(b.addedAt) || 0);
  }
}
