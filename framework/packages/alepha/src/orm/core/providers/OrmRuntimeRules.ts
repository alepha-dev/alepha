import {
  $inject,
  $store,
  Alepha,
  type RuntimeRuleOptions,
  RuntimeRulesProvider,
  type RuntimeUnit,
} from "alepha";
import { Tracer } from "alepha/tracing";

import { ormRulesOptions } from "../atoms/ormRulesOptions.ts";

/**
 * One statement as the database's runtime rules see it: its shape, the unit
 * it ran in, and where it was called from.
 */
export interface StatementSite {
  /**
   * `select`, `insert`, `update`, `delete`, or `raw` for a raw statement.
   */
  op: string;

  /**
   * The table, or empty for a raw statement.
   */
  table: string;

  /**
   * The unit of work it ran in, if any.
   */
  unit?: RuntimeUnit;

  /**
   * Captured when the repository was called, while the caller's frame was
   * still on the synchronous stack. Its `stack` is only read (formatted) when
   * a rule fires.
   */
  site?: Error;

  /**
   * Set by the repository when the answer came from its cache: no round
   * trip, so no rule counts it.
   */
  cached?: boolean;

  /**
   * A statement of an atomic batch after its first, sharing the batch's call
   * site: it counts toward the unit's statements, never as a repeat of its
   * shape (`db.repeated-query`), since the batch is one call.
   */
  batched?: boolean;

  /**
   * When it was sent to the database (`runtimeRules.now()`), while it is in
   * flight or held for `db.stalled`.
   */
  sentAt?: number;
}

/**
 * A statement over the limit of `db.slow-query`, held until the slow ones
 * beside it are over too: only then is it slow by itself, or held up.
 */
interface SlowStatement {
  statement: StatementSite;
  site: Error;
  sentAt: number;
  endedAt: number;
  durationMs: number;
  /**
   * The correlation id of its request, which may no longer be the current
   * one when it is judged.
   */
  contextId?: string;
}

/**
 * What the database rules keep about one unit while it runs.
 */
interface UnitStatements {
  count: number;
  durationMs: number;
  /**
   * The captured call sites, by shape. Capped per shape: past the cap, a
   * loop is already reported.
   */
  shapes: Map<string, { op: string; table: string; sites: Error[] }>;
  /**
   * Statements run since stream start or since the previous `emit()` on an
   * `$sse` unit. Reset on every emit.
   */
  eventCount: number;
  eventDurationMs: number;
  /**
   * Monotonic timestamp (`runtimeRules.now()`) when the current
   * `sse.repeated-query` stream window began.
   */
  windowStartedAt: number;
}

/**
 * The database's runtime rules (`alepha.orm.rules.options`):
 *
 * - `db.slow-query`: one statement over the limit, in a unit or not;
 * - `db.stalled`: unrelated statements over that limit at once, which the
 *   database held up together: answered together, or with an insert among
 *   them, which has no rows to search for. One violation for all of them and
 *   for the slow ones that follow at once, and no `db.slow-query`;
 * - `db.too-many-queries`: one request's statements over the limit, judged
 *   once the response is over (a streamed page's loaders count);
 * - `db.repeated-query`: the same shape from the same call site more often
 *   than the limit in one unit (a request, a job run, a websocket message):
 *   a query in a loop;
 * - `db.unbounded-read`: a repository read returning more rows than the limit,
 *   or an unfiltered read with no limit;
 * - `db.pool-wait`: time spent waiting to acquire a Postgres connection from
 *   the pool on long-lived Node and Bun servers (off on serverless/workerd and
 *   under test);
 * - `sse.queries-per-event`: statements an `$sse` stream runs between two
 *   emitted events (or after the last emit on close), replacing
 *   `db.too-many-queries` on `$sse` endpoints;
 * - `sse.repeated-query`: the same shape from the same call site within one
 *   stream window (`windowMs`) of an `$sse` endpoint, replacing
 *   `db.repeated-query` on `$sse` endpoints.
 *
 * A statement is described by its shape, `<op> <table>`, never its SQL.
 *
 * The call site is captured as an `Error` when the repository is entered:
 * capturing is cheap, formatting the stack is not, so a stack is only
 * formatted for a statement a rule may report. Two statements share a call
 * site when their first frame outside the ORM is the same line and column,
 * which every pass of a loop shares. Measured on 100 statements per unit,
 * capturing costs nothing visible (Node: 4.10 ms without, 4.01 ms with; Bun:
 * 1.98 ms and 2.06 ms), so every statement is captured, never a sample.
 */
export class OrmRuntimeRules {
  /**
   * Call sites kept per shape and unit: past this, a loop has long been
   * reported and more sites would only cost memory.
   */
  protected static readonly MAX_SITES = 1000;

  /**
   * How many frames a call site keeps: the ORM's, the tracer's and the
   * async context's, then the caller's.
   */
  protected static readonly STACK_DEPTH = 30;

  /**
   * Statements held up by one stall are answered together, in ms. Slow ones
   * in parallel, a dashboard's heavy reads, end further apart.
   */
  protected static readonly TOGETHER_MS = 50;

  /**
   * A slow statement sent this long after a stall, in ms, still belongs to
   * it: a job's next query, which the database holds up again.
   */
  protected static readonly AFTERMATH_MS = 1_000;

  /**
   * A statement in flight for longer than this, in ms, is waited for no
   * more: on Workers, one whose request was cancelled never comes back. A
   * stall that lasts longer is reported again.
   */
  protected static readonly ABANDONED_MS = 60_000;

  /**
   * How many statements a `db.stalled` violation names.
   */
  protected static readonly STALLED_SHAPES = 10;

  /**
   * Internal ORM and driver frames that are never confused with an application
   * method, even across separate chunks in a Bun bundle where class names are
   * omitted (#Q5362).
   */
  protected static readonly OWN_INTERNAL_METHODS = new Set([
    "capture",
    "begin",
    "statement",
    "measured",
    "signalled",
    "guard",
    "executeAt",
    "executeEach",
    "atomicBatch",
    "runAtomicBatch",
    "runTransaction",
    "runExclusiveNativeTransaction",
    "countForPage",
  ]);

  /**
   * The methods a repository call passes through before it reaches the
   * caller's frame, for telling the ORM's frames from the app's in a bundle.
   */
  protected static readonly OWN_METHODS = new Set([
    ...OrmRuntimeRules.OWN_INTERNAL_METHODS,
    "readOne",
    "holdsAny",
    "readEventLog",
    "execute",
    "run",
    "query",
    "findMany",
    "findOne",
    "findById",
    "getById",
    "getOne",
    "paginate",
    "count",
    "aggregate",
    "rows",
    "create",
    "createMany",
    "upsert",
    "upsertMany",
    "updateOne",
    "updateById",
    "updateMany",
    "save",
    "deleteMany",
    "deleteOne",
    "deleteById",
    "destroy",
    "clear",
  ]);

  /**
   * Classless tracing, ALS, and closure wrapper frames that can sit between
   * `begin`/`statement`/`execute` and an enclosing ORM frame (`guard`,
   * `runAtomicBatch`, `atomicBatch`) in a Bun bundle.
   */
  protected static readonly BRIDGE_METHODS = new Set([
    "startSpan",
    "runInSpan",
    "span",
    "overlay",
    "nest",
    "run",
    "runIsolated",
    "fn",
    "<anonymous>",
  ]);

  /**
   * ORM/analytics frames that directly precede `OrmEventLogProvider.query` or
   * `OrmAnalyticsProvider.query` in a Bun classless bundle (#Q5429).
   */
  protected static readonly ANALYTICS_QUERY_ENTRIES = new Set([
    "readEventLog",
    "readOne",
    "holdsAny",
    "run",
    "execute",
  ]);

  /**
   * Internal analytics helper frames whose caller is `Orm*Provider.query`
   * followed by `*Primitive.query` (which may live in a different chunk).
   */
  protected static readonly ANALYTICS_PROVIDER_HELPERS = new Set([
    "readEventLog",
    "readOne",
    "holdsAny",
  ]);

  /**
   * Maximum number of tracing/ALS bridge frames scanned when looking for an
   * enclosing ORM frame above a Bun classless closure.
   */
  protected static readonly MAX_BRIDGE_DEPTH = 12;

  protected readonly alepha = $inject(Alepha);
  protected readonly runtimeRules = $inject(RuntimeRulesProvider);
  protected readonly options = $store(ormRulesOptions);
  protected readonly tracer = $inject(Tracer);

  /**
   * The statements the database has not answered yet, of every unit.
   */
  protected readonly inFlight = new Set<StatementSite>();

  /**
   * Slow statements waiting for the slow ones beside them to end.
   */
  protected held: SlowStatement[] = [];

  /**
   * The last stall reported: when its first statement was sent, and its last
   * one answered.
   */
  protected stall?: { startedAt: number; endedAt: number };

  /**
   * Current active runtime unit in ALS, if any.
   */
  public currentUnit(): RuntimeUnit | undefined {
    return this.runtimeRules.currentUnit();
  }

  /**
   * Monotonic clock in milliseconds, shared with `RuntimeRulesProvider`.
   */
  public now(): number {
    return this.runtimeRules.now();
  }

  /**
   * Judge Postgres connection pool checkout wait time (`db.pool-wait`).
   * Active on long-lived Node and Bun servers only; no-op on serverless,
   * browser, and under test.
   */
  public onPoolWait(waitMs: number, runtimeUnit?: RuntimeUnit): void {
    if (
      this.alepha.isServerless() ||
      this.alepha.isTest() ||
      this.alepha.isBrowser()
    ) {
      return;
    }
    const options = this.options["db.pool-wait"];
    if (!options.enabled || waitMs <= 0) {
      return;
    }
    this.runtimeRules.judge({
      rule: "db.pool-wait",
      options,
      measured: Math.round(waitMs),
      unit: "ms",
      runtimeUnit,
      context: {
        target: "postgres-pool",
      },
    });
  }

  /**
   * Judge the slow statements held, once none that was in flight beside them
   * is still out: each by itself, or as one stall.
   *
   * Needs no timer: a statement worth waiting for is in flight, so its own
   * {@link end} comes back here.
   */
  protected settleSlow(): void {
    if (this.held.length === 0) {
      return;
    }
    const now = this.now();
    const lastEndedAt = Math.max(...this.held.map((it) => it.endedAt));
    for (const { sentAt = now } of this.inFlight) {
      if (sentAt < lastEndedAt && now - sentAt < OrmRuntimeRules.ABANDONED_MS) {
        return;
      }
    }
    const held = this.held
      .toSorted((a, b) => a.sentAt - b.sentAt)
      .filter((slow) => !this.joinsStall(slow));
    this.held = [];
    for (const beside of this.groupBy(
      held,
      (slow, group) => slow.sentAt < Math.max(...group.map((it) => it.endedAt)),
    )) {
      this.judgeBeside(beside);
    }
  }

  /**
   * Consecutive statements, split where the next one does not `belong` with
   * the group before it.
   */
  protected groupBy(
    statements: SlowStatement[],
    belongs: (slow: SlowStatement, group: SlowStatement[]) => boolean,
  ): SlowStatement[][] {
    const groups: SlowStatement[][] = [];
    for (const slow of statements) {
      const group = groups.at(-1);
      if (group && belongs(slow, group)) {
        group.push(slow);
      } else {
        groups.push([slow]);
      }
    }
    return groups;
  }

  /**
   * Whether a slow statement belongs to the stall already reported, sent
   * during it or right after: the database was slow, not the statement, and
   * the stall lasts until its answer.
   */
  protected joinsStall(slow: SlowStatement): boolean {
    const stall = this.stall;
    if (
      !stall ||
      slow.endedAt < stall.startedAt ||
      slow.sentAt > stall.endedAt + OrmRuntimeRules.AFTERMATH_MS ||
      slow.endedAt - stall.startedAt > OrmRuntimeRules.ABANDONED_MS
    ) {
      return false;
    }
    stall.endedAt = Math.max(stall.endedAt, slow.endedAt);
    return true;
  }

  /**
   * Slow statements that were in flight beside one another.
   *
   * With an insert among them, they are one stall however far apart their
   * answers are, and even when all are that same insert: an insert has no
   * rows to search for, so what is slow is the database. Without one, only
   * those answered together can be: a dashboard's heavy reads end apart.
   */
  protected judgeBeside(beside: SlowStatement[]): void {
    if (
      beside.length > 1 &&
      beside.some((it) => it.statement.op === "insert") &&
      this.reportStall(beside)
    ) {
      return;
    }
    for (const together of this.groupBy(
      beside.toSorted((a, b) => a.endedAt - b.endedAt),
      (slow, group) =>
        slow.endedAt - group[group.length - 1].endedAt <=
        OrmRuntimeRules.TOGETHER_MS,
    )) {
      this.judgeTogether(together);
    }
  }

  /**
   * Slow statements that ended together: one stall of the database when they
   * are unrelated and were in flight at once, else each slow by itself.
   */
  protected judgeTogether(together: SlowStatement[]): void {
    const shapes = new Set(together.map((it) => this.shapeOf(it.statement)));
    const lastSentAt = Math.max(...together.map((it) => it.sentAt));
    if (
      shapes.size > 1 &&
      // One after the other, and not held up together.
      together.every((it) => it.endedAt >= lastSentAt) &&
      this.reportStall(together)
    ) {
      return;
    }
    for (const { statement, site, durationMs, contextId } of together) {
      const judge = () =>
        this.runtimeRules.judge({
          rule: "db.slow-query",
          options: this.options["db.slow-query"],
          measured: durationMs,
          unit: "ms",
          // Never the unit of the statement whose end judges it.
          runtimeUnit: statement.unit ?? null,
          stack: this.callSiteOf(site).stack,
          context: this.contextOf(statement),
        });
      // Judged when another statement ends, maybe another request's: the
      // violation still belongs to the request that ran this one.
      if (contextId && contextId !== this.alepha.context.get("context")) {
        this.alepha.context.run(judge, { context: contextId });
      } else {
        judge();
      }
    }
  }

  /**
   * Report these statements as one `db.stalled`, and say whether it was: the
   * rule may be off, or its limit higher.
   *
   * It names no route and no stack, for the database is what was slow and
   * every stall is the same one. The oldest statement is named with its call
   * site all the same: on a database that runs one statement at a time, a
   * truly slow one that the others waited behind is the oldest.
   */
  protected reportStall(together: SlowStatement[]): boolean {
    const shapes = new Set(together.map((it) => this.shapeOf(it.statement)));
    const oldest = together.reduce((a, b) => (b.sentAt < a.sentAt ? b : a));
    const measured = Math.max(...together.map((it) => it.durationMs));
    const limit = this.runtimeRules.limitOf(
      "db.stalled",
      this.options["db.stalled"],
    );
    if (limit === undefined || measured <= limit) {
      return false;
    }
    this.stall = {
      startedAt: oldest.sentAt,
      endedAt: Math.max(...together.map((it) => it.endedAt)),
    };
    this.runtimeRules.report({
      rule: "db.stalled",
      measured: Math.round(measured * 10) / 10,
      limit,
      unit: "ms",
      coldStart: this.runtimeRules.isWarmingUp(),
      context: {
        target: "database",
        statements: together.length,
        shapes: [...shapes].slice(0, OrmRuntimeRules.STALLED_SHAPES).join(", "),
        oldest: this.shapeOf(oldest.statement),
        oldestAt: this.callSiteOf(oldest.site).key,
      },
    });
    return true;
  }

  protected shapeOf({ op, table }: StatementSite): string {
    return table ? `${op} ${table}` : op;
  }

  /**
   * Whether any database rule is on: the call site is only captured then.
   */
  public get enabled(): boolean {
    const options = this.options;
    return (
      options["db.slow-query"].enabled ||
      options["db.too-many-queries"].enabled ||
      options["db.repeated-query"].enabled ||
      options["db.unbounded-read"].enabled ||
      options["sse.queries-per-event"].enabled ||
      options["sse.repeated-query"].enabled
    );
  }

  /**
   * A statement is about to be sent: its shape, its unit, its call site.
   * Called synchronously from the repository's entry.
   */
  public begin(op: string, table: string): StatementSite {
    if (!this.enabled) {
      return { op, table };
    }
    return {
      op,
      table,
      unit: this.runtimeRules.currentUnit(),
      site: this.capture(),
    };
  }

  /**
   * The call site, deep enough to reach past the ORM: a traced statement
   * runs under its span and the async context, which take ten frames of
   * their own, the default depth of a stack.
   */
  protected capture(): Error {
    const depth = Error.stackTraceLimit;
    // Only a traced statement needs the depth, and a deeper capture costs
    // Node about 10 µs more per statement.
    if (!this.tracer.recording || depth >= OrmRuntimeRules.STACK_DEPTH) {
      // alepha-allow no-bare-error: captures a diagnostic stack trace only, never thrown
      return new Error();
    }
    Error.stackTraceLimit = OrmRuntimeRules.STACK_DEPTH;
    try {
      // alepha-allow no-bare-error: captures a diagnostic stack trace only, never thrown
      return new Error();
    } finally {
      Error.stackTraceLimit = depth;
    }
  }

  /**
   * A statement leaves for the database: {@link end} says when it is back.
   */
  public sent(statement: StatementSite): void {
    if (!statement.site) {
      return;
    }
    statement.sentAt = this.now();
    this.inFlight.add(statement);
  }

  /**
   * A statement came back (or failed) after `durationMs`: judge it, and
   * count it against its unit.
   */
  public end(statement: StatementSite, durationMs: number): void {
    this.inFlight.delete(statement);
    if (statement.cached || !statement.site) {
      this.settleSlow();
      return;
    }

    const limit = this.runtimeRules.limitOf(
      "db.slow-query",
      this.options["db.slow-query"],
      statement.unit,
    );
    if (limit !== undefined && durationMs > limit) {
      const endedAt = this.now();
      this.held.push({
        statement,
        site: statement.site,
        sentAt: statement.sentAt ?? endedAt - durationMs,
        endedAt,
        durationMs,
        contextId: this.alepha.context.get<string>("context"),
      });
    }
    this.settleSlow();

    const unit = statement.unit;
    if (!unit) {
      return;
    }
    const state = this.track(unit);
    if (unit.state.sse === true) {
      this.rollSseWindowIfExpired(unit, state);
      state.eventCount += 1;
      state.eventDurationMs += durationMs;
    }
    state.count += 1;
    state.durationMs += durationMs;
    if (statement.batched) {
      return;
    }
    const key = `${statement.op} ${statement.table}`;
    let shape = state.shapes.get(key);
    if (!shape) {
      shape = { op: statement.op, table: statement.table, sites: [] };
      state.shapes.set(key, shape);
    }
    if (shape.sites.length < OrmRuntimeRules.MAX_SITES) {
      shape.sites.push(statement.site);
    }
  }

  /**
   * A repository read returned `rows` rows (`db.unbounded-read`): report it
   * when they are more than the limit, or, with `fullTable` and during a
   * request, when its where names no column and it has no limit, whatever it
   * returned: the shape
   * that reads ten rows in development and the whole table in production. A
   * child list (`where: { projectId }`) is the normal shape and is not
   * reported. A cache hit is not judged: it read nothing.
   */
  public read(
    statement: StatementSite,
    rows: number,
    query: {
      where?: unknown;
      limit?: number;
      distinct?: unknown;
      groupBy?: unknown;
    },
  ): void {
    if (statement.cached || !statement.site) {
      return;
    }
    const options = this.options["db.unbounded-read"];
    const limit = this.runtimeRules.limitOf(
      "db.unbounded-read",
      options,
      statement.unit,
    );
    if (limit === undefined) {
      return;
    }
    // During a request only: a job that sweeps every project reads them all
    // on purpose. A `distinct` or `groupBy` read returns values, not rows.
    const fullTable =
      options.fullTable &&
      statement.unit?.kind === "request" &&
      query.limit == null &&
      !query.distinct &&
      !query.groupBy &&
      !this.namesColumn(query.where);
    if (rows <= limit && !fullTable) {
      return;
    }
    const stack = this.callSiteOf(statement.site).stack;
    const context = {
      ...this.contextOf(statement),
      kind: fullTable ? "full-table" : "rows",
    };
    if (rows > limit) {
      this.runtimeRules.judge({
        rule: "db.unbounded-read",
        options,
        measured: rows,
        unit: "rows",
        runtimeUnit: statement.unit,
        stack,
        context,
      });
      return;
    }
    // A full-table read is reported whatever it returned, so it is not
    // judged against the row limit: its limit is that it names a column, and
    // it has no cold-start limit.
    this.runtimeRules.report({
      rule: "db.unbounded-read",
      route: statement.unit?.route,
      method: statement.unit?.method,
      measured: rows,
      limit: 0,
      unit: "rows",
      coldStart: false,
      stack,
      context,
    });
  }

  /**
   * Whether a where names a column: any key but the `and`, `or` and `not`
   * combinators, or a combinator over one that does. A raw SQL where counts
   * as naming one: it cannot be read.
   */
  protected namesColumn(where: unknown): boolean {
    if (where == null) {
      return false;
    }
    if (Array.isArray(where)) {
      return where.some((it) => this.namesColumn(it));
    }
    if (typeof where !== "object") {
      return true;
    }
    if (Object.getPrototypeOf(where) !== Object.prototype) {
      return true;
    }
    for (const [key, value] of Object.entries(where)) {
      if (value === undefined) {
        continue;
      }
      if (key === "and" || key === "or" || key === "not") {
        if (this.namesColumn(value)) {
          return true;
        }
        continue;
      }
      return true;
    }
    return false;
  }

  /**
   * The unit's statements, created on its first one, with the callback that
   * judges them when the unit ends.
   */
  protected track(unit: RuntimeUnit): UnitStatements {
    let state = unit.state.orm as UnitStatements | undefined;
    if (!state) {
      state = {
        count: 0,
        durationMs: 0,
        shapes: new Map(),
        eventCount: 0,
        eventDurationMs: 0,
        windowStartedAt: this.runtimeRules.now(),
      };
      unit.state.orm = state;
      unit.ended.push((ended) => this.judgeUnit(ended, state!));
      // Attach unconditionally: a `server:request:before` hook (session or API
      // key lookup) may track the unit before `$sse.httpHandler` marks
      // `unit.state.sse = true`. Only `$sse` calls `emitUnit`.
      unit.emitted ??= [];
      unit.emitted.push((emitted) => this.judgeSseEmit(emitted, state!));
    }
    return state;
  }

  /**
   * An `$sse` stream emitted an event: judge how many statements ran since
   * the previous emit (or stream start), reset the per-emit carrier, and roll
   * the `sse.repeated-query` window if it has elapsed.
   */
  protected judgeSseEmit(unit: RuntimeUnit, state: UnitStatements): void {
    this.rollSseWindowIfExpired(unit, state);
    if (state.eventCount > 0) {
      this.runtimeRules.judge({
        rule: "sse.queries-per-event",
        options: this.options["sse.queries-per-event"],
        measured: state.eventCount,
        unit: "queries",
        runtimeUnit: unit,
        context: { durationMs: Math.round(state.eventDurationMs) },
      });
      state.eventCount = 0;
      state.eventDurationMs = 0;
    }
  }

  /**
   * When an `$sse` stream's current `sse.repeated-query` window has elapsed,
   * judge the completed window and start a fresh one.
   */
  protected rollSseWindowIfExpired(
    unit: RuntimeUnit,
    state: UnitStatements,
  ): void {
    const repeated = this.options["sse.repeated-query"];
    const windowMs = repeated.windowMs;
    const now = this.runtimeRules.now();
    if (windowMs <= 0 || now - state.windowStartedAt < windowMs) {
      return;
    }
    this.judgeRepeated(unit, state, "sse.repeated-query", repeated);
    state.shapes.clear();
    state.windowStartedAt = now;
  }

  /**
   * The unit is over: judge how many statements it ran (a request only), and
   * which shapes it ran in a loop. An `$sse` unit uses `sse.queries-per-event`
   * (for any trailing statements since the last emit) and `sse.repeated-query`
   * (for its final stream window) instead of whole-request limits.
   */
  protected judgeUnit(unit: RuntimeUnit, state: UnitStatements): void {
    if (unit.state.sse === true) {
      if (state.eventCount > 0) {
        this.runtimeRules.judge({
          rule: "sse.queries-per-event",
          options: this.options["sse.queries-per-event"],
          measured: state.eventCount,
          unit: "queries",
          runtimeUnit: unit,
          context: { durationMs: Math.round(state.eventDurationMs) },
        });
        state.eventCount = 0;
        state.eventDurationMs = 0;
      }
      this.judgeRepeated(
        unit,
        state,
        "sse.repeated-query",
        this.options["sse.repeated-query"],
      );
      return;
    }

    if (unit.kind === "request") {
      this.runtimeRules.judge({
        rule: "db.too-many-queries",
        options: this.options["db.too-many-queries"],
        measured: state.count,
        unit: "queries",
        runtimeUnit: unit,
        context: { durationMs: Math.round(state.durationMs) },
      });
    }

    this.judgeRepeated(
      unit,
      state,
      "db.repeated-query",
      this.options["db.repeated-query"],
    );
  }

  /**
   * Judge `state.shapes` for repeated queries from the same call site against
   * `rule` (`db.repeated-query` or `sse.repeated-query`).
   */
  protected judgeRepeated(
    unit: RuntimeUnit,
    state: UnitStatements,
    rule: "db.repeated-query" | "sse.repeated-query",
    options: RuntimeRuleOptions,
  ): void {
    const limit = this.runtimeRules.limitOf(rule, options, unit);
    if (limit === undefined) {
      return;
    }
    for (const shape of state.shapes.values()) {
      if (shape.sites.length <= limit) {
        continue;
      }
      const bySite = new Map<string, { stack: string; count: number }>();
      for (const site of shape.sites) {
        const { key, stack } = this.callSiteOf(site);
        const entry = bySite.get(key);
        if (entry) {
          entry.count += 1;
        } else {
          bySite.set(key, { stack, count: 1 });
        }
      }
      for (const { stack, count } of bySite.values()) {
        this.runtimeRules.judge({
          rule,
          options,
          measured: count,
          unit: "queries",
          runtimeUnit: unit,
          stack,
          context: { op: shape.op, table: shape.table },
        });
      }
    }
  }

  /**
   * The identifiers a violation carries: the statement's shape.
   */
  protected contextOf(statement: StatementSite): Record<string, string> {
    return statement.table
      ? { op: statement.op, table: statement.table }
      : { op: statement.op };
  }

  /**
   * The call site of a captured statement: `key`, the first frame outside
   * the ORM (equal for every pass of a loop, whatever ran before it), and
   * `stack`, the frames from there on.
   *
   * A frame is the ORM's own when its file is in `alepha`'s `orm`, `tracing`
   * or `core` module (the span and the async context a traced statement runs
   * under; their source, or their build) and is not a spec, or, in a bundle where every file is one,
   * when it is a known ORM class's method.
   */
  protected callSiteOf(site: Error): { key: string; stack: string } {
    const frames = (site.stack ?? "").split("\n").slice(1);
    const ownFiles = new Set<string>();
    const firstFile = frames[0] ? this.frameFile(frames[0]) : undefined;
    if (firstFile) {
      ownFiles.add(firstFile);
    }
    let index = 0;
    let analyticsWrapperSkipped = false;
    while (index < frames.length - 1) {
      if (this.isOwnFrame(frames[index], ownFiles)) {
        index += 1;
        continue;
      }
      const bridgeEnd = this.ownBridgeEnd(frames, index, ownFiles);
      if (bridgeEnd !== undefined) {
        index = bridgeEnd;
        continue;
      }
      if (!analyticsWrapperSkipped) {
        const analyticsEnd = this.analyticsQueryWrapperEnd(frames, index);
        if (analyticsEnd !== undefined) {
          analyticsWrapperSkipped = true;
          index = analyticsEnd;
          continue;
        }
      }
      break;
    }
    return {
      // Bun writes `at async <anonymous>` for a function that has awaited:
      // the next passes of a loop are at the same place as the first.
      key: (frames[index]?.trim() ?? "").replace(/^at async /, "at "),
      stack: frames.slice(index).join("\n"),
    };
  }

  /**
   * Whether a stack frame is the ORM's own code (see {@link callSiteOf}).
   *
   * `ownFiles` holds the file URLs of the ORM chunks seen so far (seeded from
   * `frames[0]` and expanded whenever an {@link OWN_INTERNAL_METHODS} frame
   * such as `statement`, `guard`, or `runAtomicBatch` matches): in a Bun
   * (JavaScriptCore) bundle, stack frames omit class names, so repository CRUD
   * methods (`findMany`, `findOne`, `clear`, ...) are only treated as classless
   * ORM frames when they come from a known ORM chunk, preventing an application
   * method with the same name in another chunk from being skipped (#Q5362).
   */
  protected isOwnFrame(
    frame: string,
    ownFiles?: Set<string> | string,
  ): boolean {
    const files = typeof ownFiles === "string" ? new Set([ownFiles]) : ownFiles;
    if (this.isOwnOrmFrame(frame, files)) {
      return true;
    }
    // A traced statement runs under its span: the tracer's and the async
    // context's frames sit between the ORM and the caller.
    if (
      /at (?:async )?(?:\w*Tracer|AlsProvider|Span|AsyncLocalStorage)\.\w+/.test(
        frame,
      ) ||
      frame.includes("(node:internal/") ||
      frame.includes("(node:async_hooks:")
    ) {
      return true;
    }
    return false;
  }

  /**
   * Whether `frame` belongs to the ORM itself (source path, V8 `Class.method`,
   * or Bun classless ORM method).
   */
  protected isOwnOrmFrame(frame: string, ownFiles?: Set<string>): boolean {
    if (this.isOwnPath(frame)) {
      return true;
    }
    const parsed = this.frameMethod(frame);
    if (!parsed) {
      return false;
    }
    if (parsed.className) {
      return (
        /(?:Repository|Provider|Executor|OrmRuntimeRules|AnalyticsPrimitive|EventLogPrimitive)$/.test(
          parsed.className,
        ) &&
        (OrmRuntimeRules.OWN_METHODS.has(parsed.method) ||
          (parsed.alias !== undefined &&
            OrmRuntimeRules.OWN_METHODS.has(parsed.alias)))
      );
    }
    if (OrmRuntimeRules.OWN_INTERNAL_METHODS.has(parsed.method)) {
      const file = this.frameFile(frame);
      if (file && ownFiles) {
        ownFiles.add(file);
      }
      return true;
    }
    // Analytics/event-log internal helpers (`readEventLog`, `readOne`,
    // `holdsAny`) may be bundled into the main app chunk in Bun. Skip them
    // without adding their chunk to `ownFiles` so app methods sharing names
    // with `OWN_METHODS` (`query`, `clear`, `count`, ...) in the same bundle
    // are never skipped (#Q5429).
    if (OrmRuntimeRules.ANALYTICS_PROVIDER_HELPERS.has(parsed.method)) {
      return true;
    }
    if (ownFiles && OrmRuntimeRules.OWN_METHODS.has(parsed.method)) {
      const file = this.frameFile(frame);
      return file !== undefined && ownFiles.has(file);
    }
    return false;
  }

  /**
   * Whether `frame` names a file of the ORM's modules, source or build: known
   * by its path, when the framework is not bundled with the app.
   */
  protected isOwnPath(frame: string): boolean {
    return /[\\/]alepha[\\/](?:src|dist)[\\/](?:orm|tracing|core|api[\\/]analytics)[\\/](?![^(]*__tests__)/.test(
      frame,
    );
  }

  /**
   * When `frames[start]` starts a Bun classless tracing/ALS/closure bridge
   * (such as `Repository.guard`'s `run` -> `Tracer.runInSpan` ->
   * `node:async_hooks` -> `AlsProvider.overlay` -> `guard`, or
   * `runAtomicBatch`'s `<anonymous>` -> `AlsProvider.nest` ->
   * `runTransaction`) that returns to an enclosing ORM frame, returns the
   * index of that enclosing ORM frame. Returns `undefined` when no enclosing
   * ORM frame follows, so an application callback inside `tracer.span(...)` is
   * never skipped.
   *
   * An enclosing frame known by its path ends no bridge: the framework is not
   * bundled then, its closures carry its path too, and `frames[start]`, which
   * does not, is the app's own, such as the function given to `runUnit`
   * (#Q6739).
   */
  protected ownBridgeEnd(
    frames: string[],
    start: number,
    ownFiles?: Set<string>,
  ): number | undefined {
    const limit = Math.min(
      frames.length - 1,
      start + OrmRuntimeRules.MAX_BRIDGE_DEPTH,
    );
    for (let i = start; i < limit; i++) {
      const frame = frames[i];
      if (i > start && this.isOwnOrmFrame(frame, ownFiles)) {
        return this.isOwnPath(frame) ? undefined : i;
      }
      if (this.isBridgeFrame(frame)) {
        continue;
      }
      return undefined;
    }
    return undefined;
  }

  /**
   * Skips classless Bun `at query` wrapper frames belonging to
   * `OrmEventLogProvider.query` / `EventLogPrimitive.query` (or their
   * `$analytics` equivalents) when they live in a different chunk from the ORM
   * or when JavaScriptCore tail-call-eliminated `readEventLog` (#Q5429).
   *
   * Does not add the chunk to `ownFiles`, so application methods in a single
   * app bundle (such as `clear` or an app method named `query`) are never
   * confused with ORM frames.
   */
  protected analyticsQueryWrapperEnd(
    frames: string[],
    index: number,
  ): number | undefined {
    const current = this.frameMethod(frames[index]);
    if (!current || current.className || current.method !== "query") {
      return undefined;
    }
    const prev = index > 0 ? this.frameMethod(frames[index - 1]) : undefined;
    const prev2 = index > 1 ? this.frameMethod(frames[index - 2]) : undefined;
    // Case 1: `readEventLog`/`readOne`/`holdsAny` -> `Provider.query` were
    // already skipped via `ownFiles`, leaving `Primitive.query` in another
    // chunk directly above `Provider.query`.
    if (
      prev &&
      !prev.className &&
      prev.method === "query" &&
      prev2 &&
      !prev2.className &&
      OrmRuntimeRules.ANALYTICS_PROVIDER_HELPERS.has(prev2.method)
    ) {
      return Math.min(index + 1, frames.length - 1);
    }
    // Case 2: Both `Provider.query` and `Primitive.query` sit outside
    // `ownFiles` directly above `run`/`execute`/`readEventLog`/`readOne`/
    // `holdsAny` (e.g. `readEventLog` omitted or inlined in a Bun bundle, or
    // `readEventLog` skipped without adding the app chunk to `ownFiles`).
    const next =
      index + 1 < frames.length
        ? this.frameMethod(frames[index + 1])
        : undefined;
    if (
      prev &&
      !prev.className &&
      OrmRuntimeRules.ANALYTICS_QUERY_ENTRIES.has(prev.method) &&
      next &&
      !next.className &&
      next.method === "query"
    ) {
      return Math.min(index + 2, frames.length - 1);
    }
    // Case 3: Single `Provider.query` directly above `readEventLog`/`readOne`/
    // `holdsAny` (direct provider call or tail-call-eliminated primitive).
    if (
      prev &&
      !prev.className &&
      OrmRuntimeRules.ANALYTICS_PROVIDER_HELPERS.has(prev.method)
    ) {
      return Math.min(index + 1, frames.length - 1);
    }
    return undefined;
  }

  protected isBridgeFrame(frame: string): boolean {
    if (
      frame.includes("(node:internal/") ||
      frame.includes("(node:async_hooks:") ||
      /at (?:async )?(?:\w*Tracer|AlsProvider|Span|AsyncLocalStorage)\.\w+/.test(
        frame,
      )
    ) {
      return true;
    }
    const parsed = this.frameMethod(frame);
    return (
      !!parsed &&
      !parsed.className &&
      OrmRuntimeRules.BRIDGE_METHODS.has(parsed.method)
    );
  }

  protected frameFile(frame: string): string | undefined {
    const inParens = /\(([^()]+?):\d+:\d+\)\s*$/.exec(frame);
    if (inParens) {
      return inParens[1];
    }
    const bare = /^\s*at\s+(?:async\s+)?([^\s()]+?):\d+:\d+\s*$/.exec(frame);
    return bare?.[1];
  }

  protected frameMethod(
    frame: string,
  ): { className?: string; method: string; alias?: string } | undefined {
    const match =
      /^\s*at\s+(?:async\s+)?(?:([\w$]+)\.)?([\w$]+|<anonymous>)(?:\s+\[as\s+([\w$]+)\])?\s+\(/.exec(
        frame,
      );
    if (!match) {
      return undefined;
    }
    return { className: match[1], method: match[2], alias: match[3] };
  }
}
