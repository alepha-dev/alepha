import {
  type Alepha,
  createMiddleware,
  type Infer,
  type Middleware,
  type ProvidingMiddleware,
  type ZObject,
} from "alepha";
import { OPTIONS } from "alepha/internal";

/**
 * Symbol carrying a flag schema contributed by a command middleware.
 */
export const COMMAND_FLAGS = Symbol.for("alepha.command.flags");

export interface CommandMiddlewareOptions<
  F extends ZObject | undefined = undefined,
> {
  /**
   * Name of this middleware for diagnostics and metadata inspection.
   */
  name: string;

  /**
   * Zod object schema of flags contributed by this middleware to every
   * `$command` that lists it in `use`.
   */
  flags?: F;

  /**
   * Optional configuration attached to middleware metadata.
   */
  options?: Record<string, unknown>;

  /**
   * Optional capability metadata flags.
   */
  meta?: Record<string, string>;

  /**
   * Optional execution wrapper. When omitted, the middleware contributes its
   * `flags` schema without wrapping the handler at runtime.
   */
  handler?: (context: {
    alepha: Alepha;
    next: (...args: any[]) => any;
  }) => (...args: any[]) => any;
}

/**
 * Creates a `$command` middleware that may contribute typed CLI flags (merged
 * into `command.flags` and inferred on `handler({ flags })`), wrap execution,
 * or both.
 */
export const createCommandMiddleware = <
  F extends ZObject | undefined = undefined,
  TExtra extends object = {},
>(
  config: CommandMiddlewareOptions<F>,
): F extends ZObject
  ? ProvidingMiddleware<{ flags: Infer<F> } & TExtra>
  : ProvidingMiddleware<TExtra> => {
  let mw: Middleware;

  if (config.handler) {
    mw = createMiddleware({
      name: config.name,
      options: config.options,
      meta: config.meta,
      handler: config.handler,
    });
  } else {
    mw = <T extends (...args: any[]) => any>(handler: T): T => handler;
    mw[OPTIONS] = { name: config.name };
    if (config.options != null) {
      mw[OPTIONS].options = config.options;
    }
    if (config.meta != null) {
      mw[OPTIONS].meta = config.meta;
    }
  }

  if (config.flags) {
    (mw as Middleware & { [COMMAND_FLAGS]?: ZObject })[COMMAND_FLAGS] =
      config.flags;
  }

  return mw as F extends ZObject
    ? ProvidingMiddleware<{ flags: Infer<F> } & TExtra>
    : ProvidingMiddleware<TExtra>;
};

/**
 * Returns the flag schema attached to a command middleware, if any.
 */
export const getCommandMiddlewareFlags = (
  middleware: Middleware,
): ZObject | undefined =>
  (middleware as Middleware & { [COMMAND_FLAGS]?: ZObject })[COMMAND_FLAGS];
