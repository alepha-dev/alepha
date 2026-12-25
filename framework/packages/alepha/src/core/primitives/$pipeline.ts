import { KIND } from "alepha/internal";
import { OPTIONS } from "alepha/internal";

import type { Alepha } from "../Alepha.ts";
import type { PrimitiveSide } from "../helpers/ContainerGraph.ts";
import { createPrimitive, Primitive } from "../helpers/primitive.ts";
import { $context } from "./$context.ts";

/**
 * Creates a pipeline primitive that composes middleware with a handler.
 *
 * It makes a big function which runs all functions (middleware) inside `use` array before and after the `handler` function.
 * The middleware functions are applied in the order they are defined in the `use` array.
 *
 * So PipelinePrimitive is also a base for primitives with `handler` which need some sort of plugins.
 *
 * Use `$pipeline` for standalone composition outside host primitives (`$action`, `$job`, `$page`).
 * Host primitives extend `PipelinePrimitive` directly to get middleware support.
 *
 * ```ts
 * class OrderService {
 *   processOrder = $pipeline({
 *     use: [$lock({ name: "process-order" })],
 *     handler: async (orderId: string) => {
 *       return await this.orders.updateById(orderId, { status: "paid" });
 *     },
 *   });
 * }
 * ```
 */
export function $pipeline<T extends (...args: any[]) => any>(
  options: PipelineOptions<T>,
): PipelinePrimitiveFn<T> {
  const instance = createPrimitive(PipelinePrimitive, options);
  const fn = async (...args: Parameters<T>): Promise<Awaited<ReturnType<T>>> =>
    instance.run(...args);
  // Host primitives such as SSE may expose a synchronous stream runner.
  // The standalone pipeline's callable and .run share the async contract.
  return Object.setPrototypeOf(
    Object.assign(fn, { run: fn }),
    instance,
  ) as PipelinePrimitiveFn<T>;
}

// -----------------------------------------------------------------------------------------------------------------

export class PipelinePrimitive<
  TOptions extends PipelinePrimitiveOptions = PipelinePrimitiveOptions,
> extends Primitive<TOptions> {
  /**
   * `inert` for the pure controller rule: runs only when called.
   */
  public static override readonly side: PrimitiveSide = "inert";

  public readonly handler = new PipelineHandler(
    this.innermost(),
    this.options.use,
  );

  /**
   * The function every middleware wraps, built from the options. Read when
   * the primitive is built, and again by {@link override}. A host that wraps
   * `options.handler` in something of its own overrides this, never the
   * `handler` field alone.
   */
  protected innermost(): (...args: any[]) => any {
    return this.options.handler;
  }

  /**
   * Overrides the options, and what runs with them: a new `handler` or `use`
   * goes into the {@link PipelineHandler} a route or a job registration
   * already holds, so {@link middlewares} never lists one that does not run.
   */
  public override override(partial: Partial<TOptions>): this {
    super.override(partial);
    this.handler.replace(this.innermost(), this.options.use);
    return this;
  }

  public get middlewares(): MiddlewareMetadata[] {
    return (this.options.use ?? []).map(
      (it) => it[OPTIONS] as MiddlewareMetadata,
    );
  }

  /**
   * Execute the wrapped handler.
   */
  public run(...args: any[]): any {
    return this.handler.run(...args);
  }
}

export interface MiddlewareMetadata {
  name: string;
  options?: Record<string, unknown>;

  /**
   * Free-form capability flags describing what this middleware *does*, for
   * consumers that must react to it without knowing which middleware it is.
   *
   * `options` already carries a middleware's configuration, but reading it
   * means knowing whose configuration it is, which is how the router ended up
   * matching on `name === "$secure"`, a string comparison that survives no
   * rename and admits no second implementation. `meta` is the portable half:
   * a middleware declares a capability, and anything may act on the declaration
   * without importing the module that made it.
   *
   * Flat `Record<string, string>` on purpose: serialisable, transport-safe,
   * and cheap to read from a module that shares no types with the writer.
   *
   * The framework defines four keys: {@link MIDDLEWARE_PROTECTED},
   * `MIDDLEWARE_PERMISSIONS`, `MIDDLEWARE_RESPONSES` and `MIDDLEWARE_ROLES`.
   * Applications may add their own; unknown keys are ignored.
   */
  meta?: Record<string, string>;
}

export type Middleware = (<T extends (...args: any[]) => any>(
  handler: T,
) => T) & {
  [OPTIONS]?: MiddlewareMetadata;
};

/**
 * A middleware that guarantees something to the handler it wraps.
 *
 * `$secure` is a `ProvidingMiddleware<{ user: UserAccountToken }>`: a handler
 * behind it always has a user, so a `$action` whose `use` lists it receives a
 * non-optional `user`. The brand is a type only; nothing reads it at runtime.
 */
export type ProvidingMiddleware<TProvides extends object> = Middleware & {
  readonly "~provides": TProvides;
};

/**
 * What the middlewares of a `use` tuple guarantee together, as one object
 * type. `unknown` (no constraint) when none of them provides anything.
 */
export type MiddlewareProvides<TUse extends readonly unknown[]> = [
  MiddlewareProvidesUnion<TUse>,
] extends [never]
  ? unknown
  : ProvidesIntersection<MiddlewareProvidesUnion<TUse>>;

/**
 * A union turned into the intersection of its members. `U` must be a naked
 * type parameter for the conditional to distribute: written over
 * `MiddlewareProvidesUnion<TUse>` directly it did not, and two providing
 * middlewares (`$secure()` and one adding a field) gave the handler the
 * union of what they provide instead of both.
 */
type ProvidesIntersection<U> = (
  U extends unknown ? (value: U) => void : never
) extends (value: infer I) => void
  ? I
  : never;

/**
 * The union of what each middleware of a `use` tuple provides.
 */
type MiddlewareProvidesUnion<TUse extends readonly unknown[]> = {
  [K in keyof TUse]: TUse[K] extends { readonly "~provides": infer P }
    ? P
    : never;
}[number];

export interface PipelinePrimitiveOptions<
  THandler extends (...args: any[]) => any = (...args: any[]) => any,
> {
  use?: readonly Middleware[];
  handler: THandler;
}

export interface PipelineOptions<
  T extends (...args: any[]) => any = (...args: any[]) => any,
> {
  use: readonly Middleware[];
  handler: T;
}

export interface CreateMiddlewareOptions {
  name: string;
  options?: any;

  /**
   * Capability flags for consumers that must react to what this middleware
   * does without knowing which one it is. See {@link MiddlewareMetadata.meta}.
   */
  meta?: Record<string, string>;
  handler: (context: {
    alepha: Alepha;
    next: (...args: any[]) => any;
  }) => (...args: any[]) => any;
}

/**
 * Internal class that composes middleware and the handler function.
 * This is required when adding more middleware dynamically. See `$middleware()`.
 */
export class PipelineHandler {
  protected fn: (...args: any[]) => any;
  protected middlewares: readonly Middleware[];

  /**
   * What `use()` added from outside (a router's global middleware), around
   * the primitive's own. Apart, so {@link replace} keeps it.
   */
  protected readonly outer: Middleware[] = [];

  /**
   * Wraps the whole composed pipeline on every run, outside every
   * middleware, including those `use()` adds later (a router's global
   * middleware). `$action` arms its `timeout` deadline here. It calls `run`
   * with the pipeline's arguments, so it can hand the deadline's signal to
   * the handler through them.
   */
  protected around?: (run: (...args: any[]) => any, args: any[]) => any;

  constructor(
    fn: (...args: any[]) => any,
    middlewares?: readonly Middleware[],
    around?: (run: (...args: any[]) => any, args: any[]) => any,
  ) {
    this.fn = fn;
    this.middlewares = [...(middlewares ?? [])];
    this.around = around;
  }

  protected wrapped?: (...args: any[]) => any;

  public use(...middleware: Middleware[]): void {
    this.outer.unshift(...middleware);
    this.wrapped = undefined; // reset wrapped function to apply new middleware
  }

  /**
   * Replace the function and the middlewares of its own, keeping what
   * {@link use} added around them.
   */
  public replace(
    fn: (...args: any[]) => any,
    middlewares?: readonly Middleware[],
  ): void {
    this.fn = fn;
    this.middlewares = [...(middlewares ?? [])];
    this.wrapped = undefined;
  }

  /**
   * What every middleware wrapping this handler declared about itself.
   *
   * `PipelinePrimitive.middlewares` answers the same question, but only for
   * something holding the primitive. A `ServerRoute` carries the handler
   * alone, so anything reasoning about a route from the router's side - which
   * is where preflights and other out-of-band responses are generated - had no
   * way to see what the route's own middleware was configured with.
   */
  public get metadata(): MiddlewareMetadata[] {
    return [...this.outer, ...this.middlewares]
      .map((it) => it[OPTIONS])
      .filter((it): it is MiddlewareMetadata => it != null);
  }

  /**
   * Whether any middleware wraps the function now, those {@link use} added
   * included. Not the same as a non-empty {@link metadata}: a plain function
   * is a middleware too, and declares nothing.
   */
  public get hasMiddleware(): boolean {
    return this.outer.length > 0 || this.middlewares.length > 0;
  }

  public run(...args: any[]): any {
    if (!this.wrapped) {
      this.wrapped = this.fn;
      const middlewares = [...this.outer, ...this.middlewares];
      for (let i = middlewares.length - 1; i >= 0; i--) {
        this.wrapped = middlewares[i](this.wrapped);
      }
    }

    return this.around
      ? this.around(this.wrapped, args)
      : this.wrapped(...args);
  }
}

// -----------------------------------------------------------------------------------------------------------------

export interface PipelinePrimitiveFn<
  T extends (...args: any[]) => any = (...args: any[]) => any,
> extends PipelinePrimitive<PipelineOptions<T>> {
  (...args: Parameters<T>): Promise<Awaited<ReturnType<T>>>;
  run(...args: Parameters<T>): Promise<Awaited<ReturnType<T>>>;
}

$pipeline[KIND] = PipelinePrimitive;

// -----------------------------------------------------------------------------------------------------------------

/**
 * Creates a middleware with automatic `$context()` resolution, type handling, and metadata.
 *
 * Eliminates the boilerplate of calling `$context()`, casting types, and attaching
 * `MiddlewareMetadata`. The handler receives `{ alepha, next }` and returns the
 * wrapped function directly.
 *
 * ```typescript
 * export const $logElastic = (options?: LogOptions): Middleware => {
 *   return createMiddleware({
 *     name: "$logElastic",
 *     options,
 *     handler: ({ alepha, next }) => {
 *       const elastic = alepha.inject(ElasticProvider);
 *       return async (...args) => {
 *         const result = await next(...args);
 *         elastic.push({ ... }).catch(() => {});
 *         return result;
 *       };
 *     },
 *   });
 * };
 * ```
 */
export const createMiddleware = (
  config: CreateMiddlewareOptions,
): Middleware => {
  const { alepha } = $context();

  const mw: Middleware = <T extends (...args: any[]) => any>(handler: T): T =>
    config.handler({ alepha, next: handler }) as T;

  mw[OPTIONS] = { name: config.name };

  if (config.options != null) {
    mw[OPTIONS].options = config.options;
  }

  if (config.meta != null) {
    mw[OPTIONS].meta = config.meta;
  }

  return mw;
};
