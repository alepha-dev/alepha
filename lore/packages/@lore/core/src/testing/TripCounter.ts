import { $hook, $inject } from "alepha";
import { CronProvider } from "alepha/scheduler";

/**
 * Counts the SEQUENTIAL database round trips a call makes, which is what an
 * MCP tool pays on D1 (#E76, #F1362): every statement the Worker awaits costs
 * a trip to the primary, up to ~90 ms from a US colo, and statements issued
 * together in one `Promise.all` cost one trip between them.
 *
 * `ReadCounter` counts statements; this counts the longest chain of them that
 * had to wait for one another. A tool that reads five rows in parallel
 * scores 5 there and 1 here.
 *
 * ## How
 *
 * Statements are held in their `:before` event and let go together, one batch
 * at a time. A batch leaves once `delayMs` has passed AND the call has nothing
 * left to run without it: the event loop turned {@link QUIET_TURNS} times with
 * no new statement. So a statement of the next batch was waiting on this one,
 * and the trip count is the number of batches.
 *
 * ⚠️ The time between two starts decides nothing (#Q6002): a loaded machine
 * that pauses between two statements issued together counted them as two
 * trips. `delayMs` still has to outlast work off the event loop, a query of a
 * database server included.
 *
 * The relational executor announces one `repository:read:before` per table
 * of a single query, sequentially and with the same `query` object; those
 * are one statement, held and counted once. Reads served from the ORM cache
 * emit nothing and are not trips, as on D1.
 *
 * ## Use
 *
 * `alepha.with(TripCounter)`, `reset()` right before the measured call, then
 * read `trips`. It slows every statement of the container by `delayMs`, so
 * only the specs that measure trips register it.
 *
 * It stops every cron of the container as it starts, and again on `reset()`:
 * a tick landing in the measured call (`hosts.notify-offline`, every minute: its claim on
 * `job_executions` and its `hosts` read, #Q4767) counts its statements as the
 * call's.
 */
export class TripCounter {
  /**
   * How many turns of the event loop with no new statement say that the call
   * is waiting on the batch held.
   */
  protected static readonly QUIET_TURNS = 20;

  /**
   * The least time a batch is held, for what a call does between two parallel
   * statements that is not CPU: a timer, a file, a hash. 0 holds nothing and
   * counts nothing, for a spec's setup.
   */
  public delayMs = 30;

  protected batches: Array<TripBatch> = [];
  protected seen = new WeakSet<object>();

  public get trips(): number {
    return this.batches.length;
  }

  public get statements(): number {
    return this.batches.reduce((sum, batch) => sum + batch.tables.length, 0);
  }

  /**
   * The statements grouped by trip, each named by its table: what to read
   * when a count goes up.
   */
  public get chain(): string[][] {
    return this.batches.map((batch) => [...batch.tables]);
  }

  public reset(): void {
    this.stopCrons();
    this.batches = [];
    this.seen = new WeakSet();
  }

  protected readonly crons = $inject(CronProvider);

  protected readonly onStart = $hook({
    on: "start",
    priority: "last",
    handler: () => this.stopCrons(),
  });

  protected stopCrons(): void {
    for (const cron of this.crons.getCronJobs()) this.crons.abort(cron);
  }

  protected readonly onRead = $hook({
    on: "repository:read:before",
    handler: ({ tableName, query }) => this.hold(tableName, query),
  });

  protected readonly onCreate = $hook({
    on: "repository:create:before",
    handler: ({ tableName }) => this.hold(`create ${tableName}`, undefined),
  });

  protected readonly onUpdate = $hook({
    on: "repository:update:before",
    handler: ({ tableName }) => this.hold(`update ${tableName}`, undefined),
  });

  protected readonly onDelete = $hook({
    on: "repository:delete:before",
    handler: ({ tableName }) => this.hold(`delete ${tableName}`, undefined),
  });

  protected async hold(table: string, query: unknown): Promise<void> {
    if (this.delayMs === 0) return;
    if (query && typeof query === "object") {
      if (this.seen.has(query)) return;
      this.seen.add(query);
    }
    let batch = this.batches.at(-1);
    if (!batch || batch.left) {
      batch = { tables: [], left: false, gone: Promise.resolve() };
      batch.gone = this.release(batch);
      this.batches.push(batch);
    }
    batch.tables.push(table);
    await batch.gone;
  }

  /**
   * Resolves when the batch may leave, and closes it to later statements.
   */
  protected async release(batch: TripBatch): Promise<void> {
    // Real time, on purpose: a spec that pauses `DateTimeProvider` must not
    // freeze it.
    await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    let held = batch.tables.length;
    for (let quiet = 0; quiet < TripCounter.QUIET_TURNS; quiet++) {
      await new Promise((resolve) => setImmediate(resolve));
      if (batch.tables.length === held) continue;
      held = batch.tables.length;
      quiet = -1;
    }
    batch.left = true;
  }
}

/**
 * The statements of one trip.
 */
interface TripBatch {
  tables: string[];
  left: boolean;
  gone: Promise<void>;
}
