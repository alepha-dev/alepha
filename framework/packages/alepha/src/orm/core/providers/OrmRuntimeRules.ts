import {
  $inject,
  $store,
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
}

/**
 * The database's runtime rules (`alepha.orm.rules.options`):
 *
 * - `db.slow-query`: one statement over the limit, in a unit or not;
 * - `db.too-many-queries`: one request's statements over the limit, judged
 *   once the response is over (a streamed page's loaders count);
 * - `db.repeated-query`: the same shape from the same call site more often
 *   than the limit in one unit (a request, a job run, a websocket message):
 *   a query in a loop.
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
   * The methods a repository call passes through before it reaches the
   * caller's frame, for telling the ORM's frames from the app's in a bundle.
   */
  protected static readonly OWN_METHODS = new Set([
    "begin",
    "statement",
    "execute",
    "executeAt",
    "executeEach",
    "atomicBatch",
    "runAtomicBatch",
    "measured",
    "guard",
    "query",
    "findMany",
    "findOne",
    "findById",
    "getById",
    "getOne",
    "paginate",
    "count",
    "countForPage",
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

  protected readonly runtimeRules = $inject(RuntimeRulesProvider);
  protected readonly options = $store(ormRulesOptions);
  protected readonly tracer = $inject(Tracer);

  /**
   * Whether any database rule is on: the call site is only captured then.
   */
  public get enabled(): boolean {
    const options = this.options;
    return (
      options["db.slow-query"].enabled ||
      options["db.too-many-queries"].enabled ||
      options["db.repeated-query"].enabled ||
      options["db.unbounded-read"].enabled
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
      return new Error();
    }
    Error.stackTraceLimit = OrmRuntimeRules.STACK_DEPTH;
    try {
      return new Error();
    } finally {
      Error.stackTraceLimit = depth;
    }
  }

  /**
   * A statement came back (or failed) after `durationMs`: judge it, and
   * count it against its unit.
   */
  public end(statement: StatementSite, durationMs: number): void {
    if (statement.cached || !statement.site) {
      return;
    }

    const slow = this.options["db.slow-query"];
    const limit = this.runtimeRules.limitOf(
      "db.slow-query",
      slow,
      statement.unit,
    );
    if (limit !== undefined && durationMs > limit) {
      this.runtimeRules.judge({
        rule: "db.slow-query",
        options: slow,
        measured: durationMs,
        unit: "ms",
        runtimeUnit: statement.unit,
        stack: this.callSiteOf(statement.site).stack,
        context: this.contextOf(statement),
      });
    }

    const unit = statement.unit;
    if (!unit) {
      return;
    }
    const state = this.track(unit);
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
    // judged against the row limit: its limit is that it names a column.
    this.runtimeRules.report({
      rule: "db.unbounded-read",
      route: statement.unit?.route,
      method: statement.unit?.method,
      measured: rows,
      limit: 0,
      unit: "rows",
      coldStart: statement.unit
        ? statement.unit.coldStart
        : this.runtimeRules.isWarmingUp(),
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
      state = { count: 0, durationMs: 0, shapes: new Map() };
      unit.state.orm = state;
      unit.ended.push((ended) => this.judgeUnit(ended, state!));
    }
    return state;
  }

  /**
   * The unit is over: judge how many statements it ran (a request only), and
   * which shapes it ran in a loop.
   */
  protected judgeUnit(unit: RuntimeUnit, state: UnitStatements): void {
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

    const repeated = this.options["db.repeated-query"];
    const limit = this.runtimeRules.limitOf(
      "db.repeated-query",
      repeated,
      unit,
    );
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
          rule: "db.repeated-query",
          options: repeated,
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
    let index = 0;
    while (index < frames.length - 1 && this.isOwnFrame(frames[index])) {
      index += 1;
    }
    return {
      key: frames[index]?.trim() ?? "",
      stack: frames.slice(index).join("\n"),
    };
  }

  /**
   * Whether a stack frame is the ORM's own code (see {@link callSiteOf}).
   */
  protected isOwnFrame(frame: string): boolean {
    if (
      /[\\/]alepha[\\/](?:src|dist)[\\/](?:orm|tracing|core)[\\/](?![^(]*__tests__)/.test(
        frame,
      )
    ) {
      return true;
    }
    // A traced statement runs under its span: the tracer's and the async
    // context's frames sit between the ORM and the caller.
    if (
      /at (?:async )?(?:\w*Tracer|AlsProvider|Span|AsyncLocalStorage)\.\w+/.test(
        frame,
      ) ||
      frame.includes("(node:internal/")
    ) {
      return true;
    }
    const match =
      /at (?:async )?(\w*(?:Repository|Provider|Executor|OrmRuntimeRules))\.(\w+)/.exec(
        frame,
      );
    return !!match && OrmRuntimeRules.OWN_METHODS.has(match[2]);
  }
}
