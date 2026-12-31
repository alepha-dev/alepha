import { $inject, Alepha, AlephaError } from "alepha";
import { type AuditEntity, AuditService } from "alepha/api/audits";
import type { CreateAudit } from "alepha/api/audits";
import { $logger } from "alepha/logger";
import { DatabaseProvider } from "alepha/orm";

import { ProjectAnalytics } from "../entities/projectAnalytics.ts";
import {
  ActivityChannel,
  type ActivityChannelValue,
} from "./ActivityChannel.ts";
import { BotSignatures } from "./BotSignatures.ts";

/**
 * The framework's audit log, plus the rate point that goes with it (#E65).
 *
 * ## Why a subclass and not a helper on `LoreAudits`
 *
 * Every rate the `project_activity` dataset carries is one audit row, so the
 * two writes have to be one code path or they drift the first time somebody
 * adds an audit call site and forgets the other half. `LoreAudits` declares
 * the `$audit` types; it never writes, and there are 38 `logSuccess` call
 * sites across the controllers that do. A helper there would be 38 places
 * that must remember to use it.
 *
 * `AuditService.create` is the one funnel every one of them reaches, through
 * `$audit.log` to `AuditService.record`, and it already returns the row it
 * wrote. Overriding it is therefore the whole recording surface, and
 * `alepha/api/audits` itself stays untouched - the epic's own boundary.
 *
 * Substituted in `LoreCoreApi`'s `register()`, which runs before its imports are
 * wired, so it wins over anything `AlephaApiAudits` provides.
 *
 * ## ⚠️ The point is per `create()` CALL, not per stored row
 *
 * A type that coalesces folds a burst into one row carrying an `eventCount`,
 * and `create()` still runs once per event: the fold happens inside it. So
 * recording `count: 1` here makes the dataset's sum equal `SUM(event_count)`
 * over the same window, which is exactly what `HomeController.momentum` asked
 * the audit table for. Reading `entry.eventCount` instead would count a
 * ten-event burst as 1 + 2 + ... + 10.
 */
export class LoreAuditService extends AuditService {
  protected readonly alepha = $inject(Alepha);
  protected readonly database = $inject(DatabaseProvider);
  protected readonly logger = $logger();
  protected readonly datasets = $inject(ProjectAnalytics);
  protected readonly channels = $inject(ActivityChannel);
  protected readonly signatures = $inject(BotSignatures);

  /**
   * Records an audit event, best effort (#Q2555, #Q5327).
   *
   * Every `$audit.logSuccess` reaches this beside or after the action's own
   * write. An audit insert that throws here must never turn a committed change
   * into a 500 or invite a retry that repeats it. The failure is logged at
   * error level instead, which the sigil reports as an error, and the action
   * answers success. The accepted cost: an action can occasionally succeed
   * with no audit row.
   *
   * `record`, not `create`: `AdminAuditController` calls `create` directly
   * and must keep failing loudly.
   *
   * ⚠️ **Transaction-safe (Postgres `25P02`).** When called inside an open
   * transaction (`database.inTransaction`), this defers to
   * `DatabaseProvider.afterCommit()` so a failed audit insert never aborts the
   * surrounding Postgres transaction and a rolled-back transaction records no
   * audit.
   */
  public override async record(
    type: string,
    action: string,
    options: Omit<CreateAudit, "type" | "action"> = {},
  ): Promise<AuditEntity | undefined> {
    return await this.bestEffort(type, action, () =>
      super.record(type, action, options),
    );
  }

  /**
   * {@link record} for several events, in one insert: best effort in the same
   * way, all of them or none.
   */
  public override async recordMany(
    type: string,
    action: string,
    entries: Array<Omit<CreateAudit, "type" | "action">>,
  ): Promise<void> {
    await this.bestEffort(type, action, () =>
      super.recordMany(type, action, entries),
    );
  }

  /**
   * What {@link record} promises: after the open transaction if there is
   * one, and a failure logged, never thrown.
   */
  protected async bestEffort<T>(
    type: string,
    action: string,
    run: () => Promise<T>,
  ): Promise<T | undefined> {
    const write = async (): Promise<T | undefined> => {
      try {
        return await run();
      } catch (error) {
        this.logger.error(
          `Audit '${type}:${action}' not recorded`,
          error instanceof Error
            ? error
            : new AlephaError(String(error), { cause: error }),
        );
        return undefined;
      }
    };
    if (this.database.inTransaction) {
      await this.database.afterCommit(async () => {
        await write();
      });
      return undefined;
    }
    return write();
  }

  /**
   * Writes the audit row, then the rate point beside it.
   *
   * The point is awaited rather than fired and forgotten, because on Workers
   * an un-awaited promise after the response is returned is simply dropped.
   * It is cheap: a `writeDataPoint` into Analytics Engine on production, one
   * upsert on a relational backend, nothing in memory.
   *
   * The one place an audit row is signed (#E251), so no call site has to.
   */
  public override async create(data: CreateAudit): Promise<AuditEntity> {
    const entry = await super.create(await this.signed(data));
    await this.recordActivity([entry]);
    return entry;
  }

  /**
   * {@link create} for several events: each signed, one insert, and one write
   * of their rate points.
   */
  public override async createMany(
    data: CreateAudit[],
  ): Promise<AuditEntity[]> {
    const signed: CreateAudit[] = [];
    for (const it of data) signed.push(await this.signed(it));
    const entries = await super.createMany(signed);
    await this.recordActivity(entries);
    return entries;
  }

  /**
   * The event with the bot whose request it is (#Q5918): the bot in
   * `delegate`, its job in the metadata. Only an event of the request's own
   * account is the bot's: one that names somebody else describes them.
   */
  protected async signed(data: CreateAudit): Promise<CreateAudit> {
    if (data.delegate) return data;
    const user = this.getRequestContext()?.user;
    if (!user || (data.userId && data.userId !== user.id)) return data;
    const bot = await this.signatures.current();
    const delegate = BotSignatures.keyOf(bot);
    if (!bot || !delegate) return data;
    return {
      ...data,
      delegate,
      metadata: { ...data.metadata, jobId: bot.jobId },
    };
  }

  /**
   * One point per project-scoped audit event, best effort.
   *
   * ⚠️ **Best effort is the whole contract.** An audit write must never be the
   * thing that fails the action it records - that is why `AuditService.create`
   * clamps its own text columns - and a rate point is a weaker claim still.
   * On production this is an HTTP-shaped call into Analytics Engine, so it has
   * a failure mode the audit insert does not; a throw here would fail the
   * action whose own write has already landed.
   *
   * ⚠️ **App-layer rows are skipped, not defaulted.** A sign-in, a project
   * created before there is a project to file it under, a parameter change:
   * all carry `scopeId: undefined`, and there is no project they belong to.
   * Landing them under `""` would be a real dimension value on every backend,
   * summed into no chart, and still spending Analytics Engine's per-index
   * sampling budget. `scopeType` is checked too rather than `scopeId` alone,
   * because the dataset's `project` dimension means a project id and a future
   * scope of another kind would otherwise be read as one.
   */
  protected async recordActivity(
    entries: Array<
      Pick<AuditEntity, "scopeType" | "scopeId" | "type" | "action" | "userId">
    >,
    channel: ActivityChannelValue = this.channels.current(),
  ): Promise<void> {
    const points = entries.flatMap((entry) =>
      entry.scopeType === "project" && entry.scopeId
        ? [
            {
              project: entry.scopeId,
              type: entry.type,
              action: entry.action,
              actor: entry.userId ?? "system",
              channel,
              count: 1,
            },
          ]
        : [],
    );
    if (points.length === 0) {
      return;
    }

    try {
      await this.datasets.activity.recordMany(points);
    } catch (error) {
      this.logger.warn("Activity rate point not recorded", {
        type: points[0]?.type,
        action: points[0]?.action,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
