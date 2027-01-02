import { Alepha } from "../Alepha.ts";
import { AlephaError } from "../errors/AlephaError.ts";
import type {
  RuntimeRuleOverride,
  RuntimeRuleOverrides,
  RuntimeSubrequestCounts,
  RuntimeUnit,
  RuntimeViolation,
} from "../interfaces/RuntimeRules.ts";
import { $hook } from "../primitives/$hook.ts";
import { $inject } from "../primitives/$inject.ts";
import type { runtimeRuleSchema } from "../schemas/runtimeRuleSchema.ts";
import type { Infer } from "./ZodProvider.ts";

/**
 * One runtime rule's settings, as a module's rules atom holds them.
 */
export type RuntimeRuleOptions = Infer<typeof runtimeRuleSchema>;

/**
 * The machinery every runtime rule plugs into: a linter for the running app.
 *
 * A rule is a fixed limit (a statement's duration, the statements of one
 * request, a response's size). Crossing it is a violation, reported as a
 * `runtime:rule:violated` event with what was measured, the limit, and a
 * stack when a call site is known. Nothing is thrown and the request goes on
 * unchanged: this reports what breaks a rule, the way an error is reported,
 * and is not monitoring (no metrics, no baselines).
 *
 * - **Units.** A request, a job run or a websocket message is a
 *   {@link RuntimeUnit}, seeded in the async context by its owner, so a rule
 *   judged several calls below (a query) knows which route it served, its
 *   overrides, and whether it is a cold start.
 * - **Cold start.** The first hit of a route on this instance, and any hit
 *   within `coldStartWindowMs` of `ready`, are judged against the wider
 *   `coldStartLimit`: a first request pays for lazy imports, JIT and empty
 *   caches.
 * - **Default reaction.** One `warn` log per rule, route and target every
 *   `dedupWindowMs`, timed with `performance.now()`, as every rule is: a
 *   spec's `DateTimeProvider.travel()` never fakes a violation.
 */
export class RuntimeRulesProvider {
  /**
   * Context key holding the {@link RuntimeUnit} being served.
   */
  public static readonly UNIT_KEY = "alepha.runtime.unit";

  /**
   * Key inside `RuntimeUnit.state` holding subrequest counts recorded via
   * {@link recordSubrequest}.
   */
  public static readonly SUBREQUESTS_KEY = "subrequests";

  /**
   * DOM CustomEvent name dispatched on `window` whenever a runtime rule
   * violation is reported in a browser, so Playwright guards and devtools
   * can observe violations without coupling to log formatting.
   */
  public static readonly BROWSER_EVENT = "alepha:runtime-violation";

  protected readonly alepha = $inject(Alepha);

  public options = {
    /**
     * Whether a cold start is judged against the cold-start limits.
     */
    coldStart: true,

    /**
     * How long after `ready` every hit counts as a cold start. 0 in tests,
     * where every spec starts an app: only the first hit of a route is cold
     * there.
     */
    coldStartWindowMs: this.alepha.isTest() ? 0 : 30_000,

    /**
     * How long the default listener stays quiet about a rule and route it
     * has logged.
     */
    dedupWindowMs: 10 * 60_000,

    /**
     * Whether the default listener logs violations.
     */
    log: true,
  };

  protected readyAt?: number;

  /**
   * The job runs and websocket messages running now ({@link runUnit}), and
   * those that ended since the last {@link takeEndedRuns}: what a rule that
   * cannot see the work it judges (a blocked event loop) attributes to,
   * beside the requests in flight.
   */
  protected readonly running = new Set<RuntimeUnit>();
  protected endedRuns: RuntimeUnit[] = [];
  protected readonly warmed = new Set<string>();
  protected readonly logged = new Map<string, number>();
  protected readonly endedUnits = new WeakSet<RuntimeUnit>();
  protected readonly unitEndListeners = new Set<(unit: RuntimeUnit) => void>();

  protected readonly onReady = $hook({
    on: "ready",
    handler: () => {
      this.readyAt = this.now();
    },
  });

  /**
   * The default reaction: a `warn` log, once per rule, route and
   * `context.target` per `dedupWindowMs`. Every occurrence still fires the event.
   */
  protected readonly onViolation = $hook({
    on: "runtime:rule:violated",
    handler: (violation) => {
      if (!this.options.log) {
        return;
      }
      const target = violation.context.target ?? "";
      const key = `${violation.rule} ${violation.method ?? ""} ${violation.route ?? ""} ${target}`;
      const now = this.now();
      const last = this.logged.get(key);
      if (last !== undefined && now - last < this.options.dedupWindowMs) {
        return;
      }
      this.logged.set(key, now);
      this.alepha.log?.warn(
        `Runtime rule ${violation.rule}: ${this.formatViolation(violation)}`,
        {
          rule: violation.rule,
          route: violation.route,
          method: violation.method,
          measured: violation.measured,
          limit: violation.limit,
          unit: violation.unit,
          coldStart: violation.coldStart,
          ...(violation.below ? { below: true } : {}),
          ...violation.context,
          ...(violation.stack ? { stack: violation.stack } : {}),
        },
      );
    },
  });

  /**
   * Format a violation's measure for the default `warn` log: full-table reads
   * carry `limit: 0` as a structural sentinel, so they explain what was wrong
   * rather than printing "0 rows over the limit of 0".
   */
  protected formatViolation(violation: RuntimeViolation): string {
    const suffix = violation.coldStart ? " (cold start)" : "";
    if (
      violation.rule === "db.unbounded-read" &&
      (violation.context.kind === "full-table" || violation.limit === 0)
    ) {
      return `full-table read without where or limit (${violation.measured} ${violation.unit})${suffix}`;
    }
    const relation = violation.below
      ? "under the minimum of"
      : "over the limit of";
    return `${violation.measured} ${violation.unit} ${relation} ${violation.limit}${suffix}`;
  }

  /**
   * The clock every rule times with: monotonic and real, never the
   * `DateTimeProvider`'s, which a spec can travel.
   */
  public now(): number {
    return performance.now();
  }

  /**
   * Whether a hit on `key` (`GET /api/users`, `job:sync`) is a cold start:
   * its first on this instance, or one within `coldStartWindowMs` of
   * `ready`. Marks the key as seen.
   */
  public isColdStart(key: string): boolean {
    let cold = false;
    if (!this.warmed.has(key)) {
      this.warmed.add(key);
      cold = true;
    }
    return (this.options.coldStart && cold) || this.isWarmingUp();
  }

  /**
   * Whether the app is not ready yet, or became ready less than
   * `coldStartWindowMs` ago: what is judged then, in a unit or out of one
   * (a statement at boot, a blocked loop while modules load), is judged
   * against the cold-start limit.
   */
  public isWarmingUp(): boolean {
    return (
      this.options.coldStart &&
      (this.readyAt === undefined ||
        this.now() - this.readyAt < this.options.coldStartWindowMs)
    );
  }

  /**
   * Refuse an override without a reason: the reason is what lets a reader
   * remove the exception once its cause is gone.
   */
  public assertOverrides(owner: string, rules?: RuntimeRuleOverrides): void {
    if (!rules) {
      return;
    }
    for (const [rule, override] of Object.entries(
      rules as Record<string, RuntimeRuleOverride | undefined>,
    )) {
      if (
        !override ||
        typeof override.reason !== "string" ||
        !override.reason.trim()
      ) {
        throw new AlephaError(
          `Runtime rule override '${rule}' on ${owner} has no reason: say why this primitive breaks the rule.`,
        );
      }
    }
  }

  /**
   * A new unit of work, its cold start decided now.
   */
  public createUnit(
    init: Pick<
      RuntimeUnit,
      "kind" | "route" | "method" | "overrides" | "silent"
    >,
  ): RuntimeUnit {
    return {
      ...init,
      coldStart: this.isColdStart(
        init.method
          ? `${init.method} ${init.route}`
          : `${init.kind}:${init.route}`,
      ),
      startedAt: this.now(),
      state: {},
      ended: [],
    };
  }

  /**
   * The unit being served, or `undefined` outside one.
   */
  public currentUnit(): RuntimeUnit | undefined {
    return this.alepha.context.get<RuntimeUnit>(RuntimeRulesProvider.UNIT_KEY);
  }

  /**
   * Record one or more outbound subrequests against the active
   * {@link RuntimeUnit} (HTTP calls, Cloudflare KV/R2/D1/Queue/AI/Email/WAE).
   * Safe to call from any submodule without importing server or runtime-rule
   * implementations. No-op outside an active unit.
   */
  public recordSubrequest(kind: string, count = 1): void {
    if (count <= 0) {
      return;
    }
    const unit = this.currentUnit();
    if (!unit) {
      return;
    }
    let counts = unit.state[RuntimeRulesProvider.SUBREQUESTS_KEY] as
      | RuntimeSubrequestCounts
      | undefined;
    if (!counts) {
      counts = { total: 0, byKind: {} };
      unit.state[RuntimeRulesProvider.SUBREQUESTS_KEY] = counts;
    }
    counts.total += count;
    counts.byKind[kind] = (counts.byKind[kind] ?? 0) + count;
  }

  /**
   * Read the subrequest counts accumulated on `unit` (or the current unit).
   */
  public getSubrequests(
    unit?: RuntimeUnit,
  ): RuntimeSubrequestCounts | undefined {
    const target = unit ?? this.currentUnit();
    return target?.state[RuntimeRulesProvider.SUBREQUESTS_KEY] as
      | RuntimeSubrequestCounts
      | undefined;
  }

  /**
   * Subscribe to every {@link RuntimeUnit} ending (requests, jobs, messages,
   * pages). Returns an unsubscribe function.
   */
  public onUnitEnd(listener: (unit: RuntimeUnit) => void): () => void {
    this.unitEndListeners.add(listener);
    return () => {
      this.unitEndListeners.delete(listener);
    };
  }

  /**
   * End `unit`: run its `ended` callbacks and global unit-end listeners, once.
   * A callback that throws is logged, never thrown: judging must not break
   * what it judges.
   */
  public endUnit(unit: RuntimeUnit): void {
    if (this.endedUnits.has(unit)) {
      return;
    }
    this.endedUnits.add(unit);
    for (const callback of unit.ended.splice(0)) {
      try {
        callback(unit);
      } catch (error) {
        this.alepha.log?.error("A runtime rule failed to judge a unit", {
          error,
        });
      }
    }
    for (const listener of this.unitEndListeners) {
      try {
        listener(unit);
      } catch (error) {
        this.alepha.log?.error("A runtime rule failed to judge a unit", {
          error,
        });
      }
    }
  }

  /**
   * Notify `unit`'s `emitted` callbacks that a streaming unit (`$sse`)
   * emitted an event. A callback that throws is logged, never thrown:
   * judging must not break the stream.
   */
  public emitUnit(unit: RuntimeUnit): void {
    if (!unit.emitted?.length) {
      return;
    }
    for (const callback of unit.emitted) {
      try {
        callback(unit);
      } catch (error) {
        this.alepha.log?.error("A runtime rule failed to judge a stream emit", {
          error,
        });
      }
    }
  }

  /**
   * Run `fn` as a unit of its own (a job run, a websocket message), ended
   * when it settles.
   */
  public async runUnit<R>(
    init: Pick<RuntimeUnit, "kind" | "route" | "overrides">,
    fn: () => Promise<R> | R,
  ): Promise<R> {
    const unit = this.createUnit(init);
    this.startRun(unit);
    try {
      return await this.alepha.context.overlay(
        RuntimeRulesProvider.UNIT_KEY,
        unit,
        fn,
      );
    } finally {
      this.endRun(unit);
      this.endUnit(unit);
    }
  }

  /**
   * Count `unit` among the units running now ({@link runningUnits}), for a
   * unit whose owner runs it itself rather than through {@link runUnit}: a
   * local entry of a batch request. Pair it with {@link endRun}.
   */
  public startRun(unit: RuntimeUnit): void {
    this.running.add(unit);
  }

  /**
   * `unit` stopped running: it leaves {@link runningUnits} and is kept for
   * the next {@link takeEndedRuns} (at most a hundred are kept).
   */
  public endRun(unit: RuntimeUnit): void {
    if (!this.running.delete(unit)) {
      return;
    }
    if (this.endedRuns.length < 100) {
      this.endedRuns.push(unit);
    }
  }

  /**
   * The job runs, websocket messages and local batch entries running now.
   */
  public runningUnits(): ReadonlySet<RuntimeUnit> {
    return this.running;
  }

  /**
   * The job runs, websocket messages and local batch entries that ended
   * since the last call (at most a hundred), and forget them.
   */
  public takeEndedRuns(): RuntimeUnit[] {
    const ended = this.endedRuns;
    this.endedRuns = [];
    return ended;
  }

  /**
   * The limit `rule` applies to `unit`, or `undefined` when the rule does
   * not judge it: off, overridden off, a `silent` route, an excluded route
   * pattern or method, or a cold start under `alepha dev`. A unit's override
   * replaces both limits.
   */
  public limitOf(
    rule: string,
    options: RuntimeRuleOptions | undefined,
    unit?: RuntimeUnit,
    opts?: { ignoreColdStart?: boolean },
  ): number | undefined {
    if (!options?.enabled) {
      return undefined;
    }
    const override = (
      unit?.overrides as Record<string, RuntimeRuleOverride | undefined>
    )?.[rule];
    if (override?.enabled === false) {
      return undefined;
    }
    if (unit && !override) {
      if (unit.silent) {
        return undefined;
      }
      if (unit.method && options.excludeMethods?.includes(unit.method)) {
        return undefined;
      }
      if (
        (unit.kind === "request" || unit.kind === "page") &&
        options.exclude?.some((pattern) => this.matches(unit.route, pattern))
      ) {
        return undefined;
      }
    }
    if (override?.limit !== undefined) {
      return override.limit;
    }
    if (opts?.ignoreColdStart) {
      return options.limit;
    }
    const cold = unit ? unit.coldStart : this.isWarmingUp();
    if (cold && this.alepha.isViteDev()) {
      // Under `alepha dev`, a cold start pays for compiling the modules it
      // loads, on demand: seconds, which say nothing about the app.
      return undefined;
    }
    return cold ? (options.coldStartLimit ?? options.limit) : options.limit;
  }

  /**
   * Judge one measure against `rule`, and report a violation when it crosses
   * the limit (above by default, or below when `below: true`). Returns the
   * violation, or `undefined`.
   *
   * It belongs to `runtimeUnit`, by default the unit being served. `null` is
   * for a measure taken outside any unit and judged later, inside another.
   */
  public judge(input: {
    rule: string;
    options: RuntimeRuleOptions | undefined;
    measured: number;
    unit: string;
    runtimeUnit?: RuntimeUnit | null;
    stack?: string;
    context?: RuntimeViolation["context"];
    below?: boolean;
    ignoreColdStart?: boolean;
  }): RuntimeViolation | undefined {
    const runtimeUnit =
      input.runtimeUnit === undefined
        ? this.currentUnit()
        : (input.runtimeUnit ?? undefined);
    const limit = this.limitOf(input.rule, input.options, runtimeUnit, {
      ignoreColdStart: input.ignoreColdStart,
    });
    if (limit === undefined) {
      return undefined;
    }
    const crossed = input.below
      ? input.measured < limit
      : input.measured > limit;
    if (!crossed) {
      return undefined;
    }
    const override = (
      runtimeUnit?.overrides as Record<string, RuntimeRuleOverride | undefined>
    )?.[input.rule];
    const cold = input.ignoreColdStart
      ? false
      : runtimeUnit
        ? runtimeUnit.coldStart
        : this.isWarmingUp();
    const coldStart =
      cold &&
      override?.limit === undefined &&
      input.options?.coldStartLimit !== undefined;
    const scale = Math.abs(input.measured) < 10 ? 1000 : 10;
    const violation: RuntimeViolation = {
      rule: input.rule,
      route: runtimeUnit?.route,
      method: runtimeUnit?.method,
      measured: Math.round(input.measured * scale) / scale,
      limit,
      unit: input.unit,
      coldStart,
      ...(input.below ? { below: true } : {}),
      stack: input.stack,
      context: input.context ?? {},
    };
    this.report(violation);
    return violation;
  }

  /**
   * Fire `runtime:rule:violated`. A listener's failure is caught and logged.
   * In a browser, also dispatches a DOM `CustomEvent` on `window` under
   * {@link BROWSER_EVENT}.
   */
  public report(violation: RuntimeViolation): void {
    const done = this.alepha.events.dispatch(
      "runtime:rule:violated",
      violation,
      true,
    );
    if (done) {
      done.catch(() => undefined);
    }
    if (typeof window !== "undefined" && typeof CustomEvent !== "undefined") {
      try {
        window.dispatchEvent(
          new CustomEvent(RuntimeRulesProvider.BROWSER_EVENT, {
            detail: violation,
          }),
        );
      } catch {
        // Never break the app over a browser observability event.
      }
    }
  }

  /**
   * Whether a route pattern matches `pattern`: equal, or under a prefix
   * written `/api/admin/*`.
   */
  protected matches(route: string, pattern: string): boolean {
    if (pattern.endsWith("*")) {
      const prefix = pattern.slice(0, -1).replace(/\/$/, "");
      return route === prefix || route.startsWith(`${prefix}/`);
    }
    return route === pattern;
  }
}
