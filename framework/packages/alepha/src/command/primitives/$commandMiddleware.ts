import type { PrimitiveSide } from "alepha";
import { $inject, createPrimitive, type Middleware, Primitive } from "alepha";
import { KIND } from "alepha/internal";

import { CliProvider } from "../providers/CliProvider.ts";

/**
 * Applies middleware functions (such as CLI-wide error translation or context
 * scoping) to every `$command` executed by {@link CliProvider}, both through
 * the CLI entry point and through `CliProvider.run()`.
 */
export const $commandMiddleware = (
  options: CommandMiddlewarePrimitiveOptions,
) => {
  return createPrimitive(CommandMiddlewarePrimitive, options);
};

export interface CommandMiddlewarePrimitiveOptions {
  /**
   * Middleware functions wrapping command execution.
   */
  use: readonly Middleware[];

  /**
   * Command names or paths (e.g. `"login"`, `"apps deploy"`) excluded from
   * this middleware.
   */
  exclude?: string[];
}

export class CommandMiddlewarePrimitive extends Primitive<CommandMiddlewarePrimitiveOptions> {
  /**
   * `boot` for the pure controller rule: pushes CLI-wide middleware at init.
   */
  public static override readonly side: PrimitiveSide = "boot";

  protected readonly cli = $inject(CliProvider);

  protected onInit(): void {
    this.cli.pushMiddleware(this.options);
  }
}

$commandMiddleware[KIND] = CommandMiddlewarePrimitive;
