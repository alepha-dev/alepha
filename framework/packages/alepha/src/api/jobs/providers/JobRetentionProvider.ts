import { $inject, $store, AlephaError } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import type { Repository } from "alepha/orm";
import { parseCronExpression } from "cron-schedule";

import type { jobExecutionEntity } from "../entities/jobExecutionEntity.ts";
import type {
  JobPrimitiveOptions,
  JobRetentionOptions,
  JobRetentionRule,
} from "../primitives/$job.ts";
import type { JobRuntimeRegistration } from "../providers/JobProvider.ts";
import { jobConfig } from "../schemas/jobConfigAtom.ts";
import type { JobRetention } from "../schemas/jobRetentionSchema.ts";

export type JobCadence = "frequent" | "hourly" | "daily" | "slower";

/**
 * A job's retention with every default filled in: what both run paths, the
 * trim and the admin payload read. `days` may still be a function here; it is
 * evaluated where it is used.
 */
export interface EffectiveRetention {
  ok: JobRetentionRule | false;
  error: JobRetentionRule | false;
  source: { ok: "job" | "default"; error: "job" | "default" };
  cadence?: JobCadence;
}

/**
 * The limits the trim applies to one status of one job, evaluated for this
 * tick.
 */
export interface RetentionLimit {
  last?: number;
  days?: number;
  /**
   * The newest row survives `days` (crons only): a monthly job must never look
   * like it never ran.
   */
  keepNewest: boolean;
}

/**
 * Turns a job's declared `retention` into the rule each status actually
 * follows, once, at registration.
 *
 * It is the single place that knows the defaults, so the inline cron path, the
 * outbox path, the trim and the admin payload cannot disagree about a job. A
 * cron that declares `retry` runs through the outbox like a queue job, and
 * still keeps its successes by its cadence, because the rule is decided by the
 * registration and not by the path that happens to write the row.
 */
export class JobRetentionProvider {
  protected readonly dt = $inject(DateTimeProvider);
  protected readonly config = $store(jobConfig);
  protected readonly log = $logger();

  /**
   * Ceiling on how much one trim tick will delete per (job, status).
   *
   * Bounds a single tick without being a silent cap: when it binds it is
   * logged, and the next tick resumes, so the table still converges instead
   * of growing forever.
   */
  public readonly trimMaxPerTick = 5_000;

  /**
   * The framework's opinion of how many successes a cron keeps, by how often
   * it runs. Upper bounds are inclusive, in minutes. A job overrides it per
   * job; it is not configuration.
   */
  protected readonly cadenceTable: Array<{
    cadence: JobCadence;
    maxGapMinutes: number;
    last: number;
  }> = [
    { cadence: "frequent", maxGapMinutes: 15, last: 12 },
    { cadence: "hourly", maxGapMinutes: 60, last: 24 },
    { cadence: "daily", maxGapMinutes: 24 * 60, last: 7 },
    { cadence: "slower", maxGapMinutes: Number.POSITIVE_INFINITY, last: 5 },
  ];

  /**
   * How many upcoming fire dates the cadence is measured over. Enough for an
   * irregular expression to show its shortest gap: `0 9 * * 1-5` is daily,
   * not "slower", because its weekend gap is not its shortest.
   */
  protected readonly cadenceSamples = 10;

  /**
   * Refuse a rule that cannot mean anything. Throws `AlephaError` naming the
   * job.
   */
  public validate(name: string, retention?: JobRetentionOptions): void {
    if (!retention) return;
    for (const status of ["ok", "error"] as const) {
      const rule = retention[status];
      if (rule === undefined || rule === false) continue;
      if (rule.last === undefined && rule.days === undefined) {
        throw new AlephaError(
          `Job '${name}' declares retention.${status} with neither 'last' nor 'days'. Say how many rows or how many days to keep, or pass false to record none.`,
        );
      }
      if (
        rule.last !== undefined &&
        !(Number.isInteger(rule.last) && rule.last >= 1)
      ) {
        throw new AlephaError(
          `Job '${name}' declares retention.${status}.last = ${rule.last}. 'last' is an integer of at least 1; pass false to record none.`,
        );
      }
      if (typeof rule.days === "number" && !(rule.days > 0)) {
        throw new AlephaError(
          `Job '${name}' declares retention.${status}.days = ${rule.days}. 'days' is a positive number; pass false to record none.`,
        );
      }
    }
  }

  /**
   * The effective rule of every status. Call once, at registration: the cron
   * cadence is measured here.
   */
  public resolve(
    name: string,
    options: JobPrimitiveOptions,
  ): EffectiveRetention {
    this.validate(name, options.retention);

    const cadence = options.cron
      ? this.cadenceOf(name, options.cron)
      : undefined;
    const declared = options.retention ?? {};

    const defaultOk: JobRetentionRule | false = cadence
      ? { last: this.cadenceTable.find((c) => c.cadence === cadence)!.last }
      : false;
    // A function, so an app that tunes `errorDays` after registration still
    // gets the value it set.
    const defaultError: JobRetentionRule = {
      days: () => this.config.retention.errorDays,
    };

    return {
      ok: declared.ok !== undefined ? declared.ok : defaultOk,
      error: declared.error !== undefined ? declared.error : defaultError,
      source: {
        ok: declared.ok !== undefined ? "job" : "default",
        error: declared.error !== undefined ? "job" : "default",
      },
      cadence,
    };
  }

  /**
   * The cadence bucket of a cron expression: the shortest gap among its next
   * fire dates.
   */
  public cadenceOf(name: string, expression: string): JobCadence {
    let dates: Date[];
    try {
      dates = parseCronExpression(expression).getNextDates(
        this.cadenceSamples,
        this.dt.now().toDate(),
      );
    } catch (error) {
      throw new AlephaError(
        `Invalid cron expression '${expression}' for job '${name}'`,
        { cause: error },
      );
    }
    let shortest = Number.POSITIVE_INFINITY;
    for (let i = 1; i < dates.length; i++) {
      shortest = Math.min(
        shortest,
        dates[i].getTime() - dates[i - 1].getTime(),
      );
    }
    const minutes = shortest / 60_000;
    return this.cadenceTable.find((c) => minutes <= c.maxGapMinutes)!.cadence;
  }

  /**
   * The rule a status follows. `cancelled` follows `error`.
   */
  public ruleFor(
    retention: EffectiveRetention,
    status: "ok" | "error" | "cancelled",
  ): JobRetentionRule | false {
    return status === "ok" ? retention.ok : retention.error;
  }

  /**
   * Whether rows of this status are written at all.
   */
  public records(
    retention: EffectiveRetention,
    status: "ok" | "error" | "cancelled",
  ): boolean {
    return this.ruleFor(retention, status) !== false;
  }

  /**
   * What the trim applies to one status this tick, or `false` when every row
   * of that status goes. `maxRows` caps a default rule only.
   */
  public limitFor(
    retention: EffectiveRetention,
    kind: "cron" | "queue",
    status: "ok" | "error" | "cancelled",
  ): RetentionLimit | false {
    const rule = this.ruleFor(retention, status);
    if (rule === false) return false;
    const source =
      status === "ok" ? retention.source.ok : retention.source.error;
    const cap =
      source === "default" ? this.config.retention.maxRows : undefined;
    const last =
      cap === undefined
        ? rule.last
        : Math.min(rule.last ?? Number.POSITIVE_INFINITY, cap);
    return {
      last,
      days: this.daysOf(rule),
      keepNewest: kind === "cron",
    };
  }

  /**
   * The admin payload: the same rules, with `days` evaluated now.
   */
  public describe(retention: EffectiveRetention): JobRetention {
    const plain = (rule: JobRetentionRule | false) => {
      if (rule === false) return false as const;
      const days = this.daysOf(rule);
      return {
        ...(rule.last !== undefined ? { last: rule.last } : {}),
        ...(days !== undefined ? { days } : {}),
      };
    };
    return {
      ok: plain(retention.ok),
      error: plain(retention.error),
      source: { ...retention.source },
      ...(retention.cadence ? { cadence: retention.cadence } : {}),
    };
  }

  /**
   * `days`, evaluated. A function that returns something other than a
   * positive number (a parameter edited to nonsense) is read as no age limit
   * rather than as "everything is too old".
   */
  protected daysOf(rule: JobRetentionRule): number | undefined {
    if (rule.days === undefined) return undefined;
    const days = typeof rule.days === "function" ? rule.days() : rule.days;
    return Number.isFinite(days) && days > 0 ? days : undefined;
  }

  // --- Ring-buffer trim ------------------------------------------------------------------------------------------

  /**
   * The where-clause that spares a row its retention floor: no
   * `expiresAt`, or one already past.
   */
  public floorWhere(): Record<string, any> {
    const now = this.dt.nowISOString();
    return {
      or: [{ expiresAt: { isNull: true } }, { expiresAt: { lte: now } }],
    };
  }

  /**
   * How many ids go into one `DELETE ... WHERE id IN (...)`.
   *
   * Sized from the driver: 500, or ten under its bound-parameter ceiling when
   * that is lower. D1 binds at most 100 parameters per statement, so the chunk
   * is 90 there, and stays 500 on SQLite and Postgres.
   */
  public trimChunkSize(
    executions: Repository<typeof jobExecutionEntity.schema>,
  ): number {
    return Math.min(500, executions.provider.maxBoundParameters - 10);
  }

  /**
   * The trim's first phase: delete every row whose job name no job in this
   * container declares, whatever its status.
   *
   * Skipped when no job is registered.
   */
  public async purgeUnregistered(
    executions: Repository<typeof jobExecutionEntity.schema>,
    jobs: Map<string, JobRuntimeRegistration>,
    chunkSize = this.trimChunkSize(executions),
  ): Promise<void> {
    if (jobs.size === 0) return;

    let deleted = 0;
    try {
      const present = (await executions.aggregate({
        select: { jobName: true },
        groupBy: ["jobName"],
      })) as Array<{ jobName: string }>;
      const unknown = present
        .map((row) => row.jobName)
        .filter((name) => !jobs.has(name));
      if (unknown.length === 0) return;

      // The names go in groups of at most one chunk: each name is a bound
      // parameter of the find, so a group plus the floor's two stays under
      // the driver's ceiling (100 on D1) however many names were retired.
      const size = chunkSize;
      for (
        let start = 0;
        start < unknown.length && deleted < this.trimMaxPerTick;
        start += size
      ) {
        const group = unknown.slice(start, start + size);
        while (deleted < this.trimMaxPerTick) {
          const chunk = Math.min(size, this.trimMaxPerTick - deleted);
          const rows = await executions.findMany({
            where: { jobName: { inArray: group }, ...this.floorWhere() },
            columns: ["id"],
            limit: chunk,
          });
          if (rows.length === 0) break;
          await executions.deleteMany({
            id: { inArray: rows.map((r) => r.id) },
          });
          deleted += rows.length;
          if (rows.length < chunk) break;
        }
      }
      if (deleted > 0) {
        this.log.info(
          `Purged ${deleted} execution row(s) of jobs no longer registered`,
        );
      }
      if (deleted >= this.trimMaxPerTick) {
        this.log.info(
          `Purge of unregistered jobs hit its per-tick ceiling (${deleted} removed); the rest waits for the next tick`,
        );
      }
    } catch (e) {
      this.log.warn("Failed to purge rows of unregistered jobs", e);
    }
  }

  /**
   * Enforce every job's retention using one grouped query for the whole tick.
   */
  public async trimRingBuffers(
    executions: Repository<typeof jobExecutionEntity.schema>,
    jobs: Map<string, JobRuntimeRegistration>,
    chunkSize = this.trimChunkSize(executions),
  ): Promise<void> {
    await this.purgeUnregistered(executions, jobs, chunkSize);

    let groups: Array<{
      jobName: string;
      status: string;
      id: { count: number };
      completedAt: { min: unknown };
    }>;
    try {
      groups = (await executions.aggregate({
        select: {
          jobName: true,
          status: true,
          id: { count: true },
          completedAt: { min: true },
        },
        where: { status: { inArray: ["ok", "error", "cancelled"] } },
        groupBy: ["jobName", "status"],
      })) as typeof groups;
    } catch (e) {
      this.log.warn("Failed to read execution counts for trim", e);
      return;
    }

    const now = this.dt.now();
    for (const group of groups) {
      const reg = jobs.get(group.jobName);
      if (!reg) continue;
      const status = group.status as "ok" | "error" | "cancelled";
      const total = Number(group.id.count ?? 0);
      if (total === 0) continue;

      const limit = this.limitFor(reg.retention, reg.kind, status);
      if (limit === false) {
        // Not recorded: whatever is left from before goes.
        await this.trimByStatus(
          executions,
          reg.name,
          status,
          {
            total,
            last: 0,
            keepNewest: false,
          },
          chunkSize,
        );
        continue;
      }

      const overCount = limit.last !== undefined && total > limit.last;
      const cutoff =
        limit.days !== undefined
          ? now.subtract(limit.days * 86_400_000, "millisecond")
          : undefined;
      const oldest = new Date(group.completedAt?.min as any).getTime();
      const holdsOld =
        cutoff !== undefined &&
        // An unreadable minimum is left to the SQL comparison to decide.
        (Number.isNaN(oldest) || oldest < cutoff.valueOf()) &&
        // A cron's only row is its newest, which outlives the window.
        !(limit.keepNewest && total <= 1);

      if (!overCount && !holdsOld) continue;
      await this.trimByStatus(
        executions,
        reg.name,
        status,
        {
          total,
          last: overCount ? limit.last : undefined,
          cutoff: holdsOld ? cutoff?.toISOString() : undefined,
          keepNewest: limit.keepNewest,
        },
        chunkSize,
      );
    }
  }

  /**
   * Delete one status of one job back to its limits, in chunks: first every
   * row past the newest `last`, then every row that completed before
   * `cutoff`, sparing the newest row when `keepNewest`.
   */
  public async trimByStatus(
    executions: Repository<typeof jobExecutionEntity.schema>,
    jobName: string,
    status: "ok" | "error" | "cancelled",
    plan: {
      total: number;
      last?: number;
      cutoff?: string;
      keepNewest: boolean;
    },
    chunkSize = this.trimChunkSize(executions),
  ): Promise<void> {
    // `createdAt`, not `completedAt`: `(jobName, status, createdAt)` serves it.
    // No index leads `completedAt`, so that order fetched and sorted every row
    // of the job and status on each chunk, which on a busy job passed D1's 5 s
    // timeout (#Q3019). The two only disagree on runs that overlapped.
    const newestFirst = [
      { column: "createdAt" as const, direction: "desc" as const },
    ];
    let deleted = 0;
    let unfinished = false;
    try {
      if (plan.last !== undefined && plan.total > plan.last) {
        const over = plan.total - plan.last;
        let removed = 0;
        while (removed < over && deleted < this.trimMaxPerTick) {
          const chunk = Math.min(
            chunkSize,
            over - removed,
            this.trimMaxPerTick - deleted,
          );
          // `offset: last` past a newest-first ordering is the tail. Re-read
          // each round rather than paging: the previous chunk is gone, so the
          // same offset lands on the next-oldest rows.
          // A row inside its `expiresAt` floor is never trimmed.
          const rows = await executions.findMany({
            where: {
              jobName: { eq: jobName },
              status: { eq: status },
              ...this.floorWhere(),
            },
            orderBy: newestFirst,
            columns: ["id"],
            offset: plan.last,
            limit: chunk,
          });
          if (rows.length === 0) break;
          await executions.deleteMany({
            id: { inArray: rows.map((r) => r.id) },
          });
          removed += rows.length;
          deleted += rows.length;
        }
        if (removed < over && deleted >= this.trimMaxPerTick) {
          unfinished = true;
        }
      }

      if (plan.cutoff !== undefined && deleted < this.trimMaxPerTick) {
        let spare: string | undefined;
        if (plan.keepNewest) {
          const newest = await executions.findMany({
            where: { jobName: { eq: jobName }, status: { eq: status } },
            orderBy: newestFirst,
            columns: ["id"],
            limit: 1,
          });
          spare = newest[0]?.id;
        }
        while (deleted < this.trimMaxPerTick) {
          const chunk = Math.min(chunkSize, this.trimMaxPerTick - deleted);
          // `createdAt < cutoff` changes no answer, since a row is created
          // before it completes, and with the order on `createdAt` it makes
          // this a range of `(jobName, status, createdAt)`. Without them no
          // index leads `completedAt`, and Postgres read every row of the
          // job and status to find the few past the window: a sequential
          // scan of 500k rows took 196 ms for 23 rows, against 0.05 ms for
          // the range (#Q5773).
          const where = executions.createQueryWhere();
          where.jobName = { eq: jobName };
          where.status = { eq: status };
          where.createdAt = { lt: plan.cutoff };
          where.completedAt = { lt: plan.cutoff };
          Object.assign(where, this.floorWhere());
          if (spare) where.id = { ne: spare };
          const rows = await executions.findMany({
            where,
            orderBy: [{ column: "createdAt", direction: "asc" }],
            columns: ["id"],
            limit: chunk,
          });
          if (rows.length === 0) break;
          await executions.deleteMany({
            id: { inArray: rows.map((r) => r.id) },
          });
          deleted += rows.length;
          if (rows.length < chunk) break;
          if (deleted >= this.trimMaxPerTick) unfinished = true;
        }
      }

      if (deleted > 0) {
        this.log.debug(`Trimmed ${deleted} ${status} rows for '${jobName}'`);
      }
      if (unfinished) {
        // Visible, unlike the cap this replaces. The next tick continues.
        this.log.info(
          `Trim of '${jobName}' ${status} rows hit its per-tick ceiling after ${deleted} removed, the rest waits for the next tick`,
        );
      }
    } catch (e) {
      this.log.warn(`Failed to trim ${status} rows for '${jobName}'`, e);
    }
  }
}
