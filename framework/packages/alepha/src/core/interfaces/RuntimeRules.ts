/**
 * The runtime rules an app knows, by name: one key per rule, augmented by
 * the module that judges it.
 *
 * ```ts
 * declare module "alepha" {
 *   interface RuntimeRules {
 *     "db.slow-query": true;
 *   }
 * }
 * ```
 *
 * The keys type the per-primitive override (`rules` on `$action`, `$page`,
 * `$sse`, `$job` and `$websocket`) and the `rule` of a
 * {@link RuntimeViolation}.
 */
export interface RuntimeRules {}

/**
 * The name of a runtime rule, as a module declared it in {@link RuntimeRules}.
 */
export type RuntimeRuleName = Extract<keyof RuntimeRules, string>;

/**
 * One rule's override on one primitive: a wider (or narrower) limit, or the
 * rule turned off, and why. The reason is required, as an `eslint-disable`
 * comment's is: an exception nobody explained is an exception nobody can
 * remove.
 */
export interface RuntimeRuleOverride {
  /**
   * `false` turns the rule off for this primitive.
   */
  enabled?: boolean;

  /**
   * The limit for this primitive, in the rule's unit. It replaces the
   * cold-start limit too.
   */
  limit?: number;

  /**
   * Why this primitive breaks the rule on purpose.
   */
  reason: string;
}

/**
 * A primitive's overrides, by rule.
 */
export type RuntimeRuleOverrides = {
  [K in RuntimeRuleName]?: RuntimeRuleOverride;
};

/**
 * One crossing of a runtime rule: what was measured, against which limit.
 */
export interface RuntimeViolation {
  /**
   * The rule crossed (`db.slow-query`).
   */
  rule: string;

  /**
   * The route pattern of the unit it happened in (`/api/users/:id`), the job
   * name of a job run, or absent outside any unit.
   */
  route?: string;

  /**
   * The HTTP method of the request, when it happened during one.
   */
  method?: string;

  /**
   * What was measured, in `unit`.
   */
  measured: number;

  /**
   * The limit it crossed, in `unit`.
   */
  limit: number;

  /**
   * `ms`, `bytes`, `queries`, `rows`.
   */
  unit: string;

  /**
   * Whether it was judged against the cold-start limit: the first hit of its
   * route on this instance, or a hit just after the app became ready.
   */
  coldStart: boolean;

  /**
   * Whether the violation crossed a lower bound (`measured < limit`), such as
   * a cache hit rate dropping below its minimum. Absent (or `false`) for
   * upper-bound rules (`measured > limit`).
   */
  below?: boolean;

  /**
   * Where it happened, when a call site is known (a query's caller). Absent
   * when the only honest answer is the route.
   */
  stack?: string;

  /**
   * Identifiers that say what was being done (`op`, `table`, `kind`), never
   * a value or a statement's text.
   */
  context: Record<string, string | number | boolean>;
}

/**
 * Outbound subrequest counts accumulated during one {@link RuntimeUnit},
 * recorded via `RuntimeRulesProvider.recordSubrequest`.
 */
export interface RuntimeSubrequestCounts {
  total: number;
  byKind: Record<string, number>;
}

/**
 * A unit of work the runtime rules judge: an HTTP request, a job run, a
 * websocket message, or a browser page. Seeded in the async context by the
 * unit's owner (`RuntimeRulesProvider.UNIT_KEY`), so a layer several calls
 * below (the ORM) can count against it, and ended by that owner, which runs
 * the `ended` callbacks.
 */
export interface RuntimeUnit {
  kind: "request" | "job" | "message" | "page";

  /**
   * The route pattern, the job name, or the websocket's path.
   */
  route: string;

  /**
   * The HTTP method, for a request.
   */
  method?: string;

  /**
   * The overrides of the primitive serving it.
   */
  overrides?: RuntimeRuleOverrides;

  /**
   * Whether the unit is excluded from every rule (`silent: true` routes).
   */
  silent?: boolean;

  /**
   * The unit this one runs inside: a local entry's batch request.
   * The event loop probe blames the entry rather than its batch.
   */
  parent?: RuntimeUnit;

  /**
   * Whether this is a cold start (see {@link RuntimeViolation.coldStart}).
   */
  coldStart: boolean;

  /**
   * `performance.now()` when the unit began.
   */
  startedAt: number;

  /**
   * Scratch space for the modules that judge the unit, by module.
   */
  state: Record<string, unknown>;

  /**
   * Called once, when the unit's owner ends it.
   */
  ended: Array<(unit: RuntimeUnit) => void>;

  /**
   * Called whenever a streaming unit (`$sse`) emits an event, so rules that
   * judge per emitted event can evaluate the interval since the previous emit
   * and reset their per-event carrier.
   */
  emitted?: Array<(unit: RuntimeUnit) => void>;
}
