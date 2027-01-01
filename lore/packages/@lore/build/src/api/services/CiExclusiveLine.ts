import { chunkList, HostJobs, type HostJobWriteHold } from "@lore/core/api";
import { projects } from "@lore/core/schemas";
import { $hook, $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $repository } from "alepha/orm";

import { type CodeCiJobRow, codeCiJobs } from "../entities/codeCiJobs.ts";
import { type CodeCiRunRow, codeCiRuns } from "../entities/codeCiRuns.ts";
import { CI_RUN_TERMINAL } from "../schemas/ciRunValues.ts";
import { type CiRunner, CiRunnerPoolService } from "./CiRunnerPoolService.ts";
import { CiSchedulerService } from "./CiSchedulerService.ts";

/**
 * One exclusive job that runs on a machine, or is ready and waits for it.
 */
export interface CiExclusiveJob {
  ciJob: CodeCiJobRow;
  run: CodeCiRunRow;
  /**
   * The machine it waits for; absent on a running one.
   */
  runner?: CiRunner;
  hold: HostJobWriteHold;
}

/**
 * The exclusive jobs of the whole instance, machine by machine.
 */
export interface CiExclusiveRead {
  /**
   * Those that keep a machine's write lane: the running one first, then the
   * waiting ones, the oldest first.
   */
  lines: Map<string, CiExclusiveJob[]>;
  /**
   * The waiting ones that keep none: they need another job first, or their
   * machine is offline, not attached or cannot run them.
   */
  aside: CodeCiJobRow[];
}

/**
 * The exclusive jobs of Lore CI (#Q6816): one takes every write slot of the
 * machine it names, once the write jobs already there have ended.
 *
 * A machine's write lane is held for the first job of its line. That hold is
 * read from the jobs each time and never stored, so a cancel, a crash or a
 * restart leaves none behind; core reads it through `HostJobs`.
 */
export class CiExclusiveLine {
  /**
   * How long a line waits for ordinary write jobs to end before every job in
   * it is given up and the lane reopens.
   */
  public static readonly LIMIT_HOURS = 2;
  protected static readonly LIMIT_MS =
    CiExclusiveLine.LIMIT_HOURS * 60 * 60 * 1000;

  protected readonly ciJobs = $repository(codeCiJobs);
  protected readonly runs = $repository(codeCiRuns);
  protected readonly projects = $repository(projects);
  protected readonly pools = $inject(CiRunnerPoolService);
  protected readonly hostJobsPort = $inject(HostJobs);
  protected readonly dt = $inject(DateTimeProvider);

  protected readonly onStart = $hook({
    on: "start",
    handler: () => {
      this.hostJobsPort.registerWriteHolds((ids) => this.holds(ids));
    },
  });

  /**
   * What holds each of these machines; one that is free is absent.
   */
  public async holds(
    machineIds: string[],
  ): Promise<Map<string, HostJobWriteHold>> {
    const { lines } = await this.read();
    const holds = new Map<string, HostJobWriteHold>();
    for (const id of machineIds) {
      const first = lines.get(id)?.[0];
      if (first) holds.set(id, first.hold);
    }
    return holds;
  }

  /**
   * Reads every exclusive job that has not ended: one query when there is
   * none.
   */
  public async read(): Promise<CiExclusiveRead> {
    const lines: CiExclusiveRead["lines"] = new Map();
    const aside: CodeCiJobRow[] = [];
    const rows = await this.ciJobs.findMany({
      where: {
        exclusive: { eq: true },
        status: { inArray: ["queued", "running"] },
      },
      orderBy: [
        { column: "createdAt", direction: "asc" },
        { column: "id", direction: "asc" },
      ],
    });
    if (rows.length === 0) return { lines, aside };

    const runById = new Map<string, CodeCiRunRow>();
    const siblings: CodeCiJobRow[] = [];
    for (const ids of chunkList([...new Set(rows.map((it) => it.runId))])) {
      const [runRows, jobRows] = await Promise.all([
        this.runs.findMany({ where: { id: { inArray: ids } } }),
        this.ciJobs.findMany({ where: { runId: { inArray: ids } } }),
      ]);
      for (const run of runRows) runById.set(run.id, run);
      siblings.push(...jobRows);
    }
    const projectIds = [
      ...new Set([...runById.values()].map((run) => run.projectId)),
    ];
    const [pools, projectRows] = await Promise.all([
      this.pools.readMany(projectIds),
      this.projects.findMany({
        where: { id: { inArray: projectIds } },
        columns: ["id", "title"],
      }),
    ]);
    const titles = new Map(projectRows.map((it) => [it.id, it.title]));

    const waiting: Array<[string, CiExclusiveJob]> = [];
    for (const ciJob of rows) {
      const run = runById.get(ciJob.runId);
      if (!run) continue;
      const running = ciJob.status === "running";
      const hold: HostJobWriteHold = {
        subjectId: ciJob.id,
        label: `job "${ciJob.name}" of ${titles.get(run.projectId) ?? `project ${run.projectId}`}`,
        running,
      };
      if (running) {
        if (!ciJob.machineId) continue;
        const line = lines.get(ciJob.machineId) ?? [];
        line.push({ ciJob, run, hold });
        lines.set(ciJob.machineId, line);
        continue;
      }
      const runner = this.runnerFor(
        ciJob,
        run,
        siblings.filter((it) => it.runId === run.id),
        pools.get(run.projectId) ?? [],
      );
      if (!runner) {
        aside.push(ciJob);
        continue;
      }
      waiting.push([runner.id, { ciJob, run, runner, hold }]);
    }
    for (const [machineId, job] of waiting) {
      const line = lines.get(machineId) ?? [];
      line.push(job);
      lines.set(machineId, line);
    }
    return { lines, aside };
  }

  /**
   * The machine a waiting job keeps, or none: it is not ready, or that
   * machine could not start it even with an empty lane. One that upgrades its
   * Bay is kept: the job goes right after.
   */
  protected runnerFor(
    ciJob: CodeCiJobRow,
    run: CodeCiRunRow,
    siblings: CodeCiJobRow[],
    pool: CiRunner[],
  ): CiRunner | undefined {
    if (run.parentJobId || CI_RUN_TERMINAL.includes(run.status)) return;
    if (!CiSchedulerService.dependenciesSatisfied(ciJob, siblings)) return;
    const needs = run.snapshot[ciJob.jobKey];
    if (!needs?.machine) return;
    return pool.find(
      (it) =>
        !CiRunnerPoolService.misfit(needs, it) &&
        it.write > 0 &&
        it.blocked !== "offline" &&
        it.blocked !== "outdated",
    );
  }

  /**
   * Whether the line waits for ordinary write jobs to end, which is what its
   * clock counts: not while an exclusive one runs, nor during an upgrade.
   */
  public static waitsForWriters(line: CiExclusiveJob[]): boolean {
    const runner = line[0]?.runner;
    return Boolean(runner && !runner.blocked && runner.busy > 0);
  }

  /**
   * Runs the clock of each job of the line, and answers whether one of them
   * has waited past the limit.
   */
  public async tick(line: CiExclusiveJob[]): Promise<boolean> {
    const now = this.dt.nowMillis();
    let over = false;
    for (const { ciJob } of line) {
      if (!ciJob.waitingSince) {
        await this.ciJobs.updateMany(
          {
            id: { eq: ciJob.id },
            status: { eq: "queued" },
            waitingSince: { isNull: true },
          },
          { waitingSince: new Date(now).toISOString() },
        );
      }
      if (this.waited(ciJob, now) >= CiExclusiveLine.LIMIT_MS) over = true;
    }
    return over;
  }

  /**
   * Stops the clock of these jobs, what they waited so far kept.
   */
  public async pause(jobs: CodeCiJobRow[]): Promise<void> {
    const now = this.dt.nowMillis();
    for (const ciJob of jobs) {
      if (!ciJob.waitingSince || ciJob.status !== "queued") continue;
      await this.ciJobs.updateMany(
        {
          id: { eq: ciJob.id },
          status: { eq: "queued" },
          waitingSince: { eq: ciJob.waitingSince },
        },
        {
          waitedMs: this.waited(ciJob, now),
          waitingSince: null as never,
        },
      );
    }
  }

  protected waited(ciJob: CodeCiJobRow, now: number): number {
    const since = ciJob.waitingSince ? Date.parse(ciJob.waitingSince) : now;
    return (ciJob.waitedMs ?? 0) + Math.max(0, now - since);
  }

  /**
   * Offers the machines these ended jobs waited for what they held back: a
   * job cancelled or given up before it started frees no slot, so nothing
   * else would before the next sweep.
   */
  public async reopen(run: CodeCiRunRow, jobs: CodeCiJobRow[]): Promise<void> {
    const slugs = new Set(
      jobs
        .filter((it) => it.exclusive && !it.hostJobId)
        .flatMap((it) => run.snapshot[it.jobKey]?.machine ?? []),
    );
    if (slugs.size === 0) return;
    const pool = (await this.pools.readMany([run.projectId])).get(
      run.projectId,
    );
    for (const runner of pool ?? []) {
      if (!slugs.has(runner.slug) || runner.shadowed) continue;
      await this.hostJobsPort.resume(runner.id);
    }
  }
}
