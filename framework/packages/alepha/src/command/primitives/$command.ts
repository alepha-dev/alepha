import type * as fs from "node:fs/promises";
import type { glob } from "node:fs/promises";

import type { PrimitiveSide } from "alepha";
import {
  type Async,
  createPrimitive,
  type Infer,
  type Middleware,
  type MiddlewareProvides,
  PipelinePrimitive,
  type PipelinePrimitiveOptions,
  type ZObject,
  type ZType,
  z,
} from "alepha";
import { KIND } from "alepha/internal";

import type { AskMethods } from "../helpers/Asker.ts";
import { getCommandMiddlewareFlags } from "../helpers/commandMiddleware.ts";
import type { RunnerMethod } from "../helpers/Runner.ts";

/**
 * Declares a CLI command.
 *
 * This primitive allows you to define a command, its flags, and its handler
 * within your Alepha application structure.
 *
 * A flag is passed as `--name value` or `--name=value`. A boolean flag needs
 * no value: `--compile` turns it on, and either `--no-compile` or
 * `--compile=false` turns it off. A `--` token ends flag parsing, so every
 * token after it is an argument even when it starts with a dash.
 */
export const $command = <
  T extends ZObject = ZObject,
  A extends ZType = ZType,
  E extends ZObject = ZObject,
  const TUse extends readonly Middleware[] = [],
>(
  options: CommandPrimitiveOptions<T, A, E, TUse>,
) =>
  createPrimitive(
    CommandPrimitive<T, A, E>,
    options as unknown as CommandPrimitiveOptions<
      T,
      A,
      E,
      readonly Middleware[]
    >,
  );

// ---------------------------------------------------------------------------------------------------------------------

export interface CommandPrimitiveOptions<
  T extends ZObject,
  A extends ZType,
  E extends ZObject = ZObject,
  TUse extends readonly Middleware[] = readonly Middleware[],
> extends PipelinePrimitiveOptions<
  (args: CommandHandlerArgs<T, A, E, TUse>) => Async<void>
> {
  /**
   * Middlewares wrapping this command's handler. A middleware created with
   * {@link createCommandMiddleware} may also contribute typed CLI flags that
   * are merged into `command.flags`.
   */
  use?: TUse;

  /**
   * The handler function to execute when the command is matched.
   *
   * For parent commands with children, the handler is called when:
   * - The parent command is invoked without a subcommand
   * - The parent command is invoked with --help (to show available subcommands)
   */
  handler: (args: CommandHandlerArgs<T, A, E, TUse>) => Async<void>;

  /**
   * The name of the command. If omitted, the property key is used.
   *
   * An empty string "" denotes the root command.
   */
  name?: string;

  /**
   * A short description of the command, shown in the help message.
   */
  description?: string;

  /**
   * An array of alternative names for the command.
   */
  aliases?: string[];

  /**
   * A Zod object schema defining the flags for the command.
   *
   * Each key is a flag: `verbose` is `--verbose`. A boolean flag may be
   * passed bare (`--verbose`), turned off with `--no-verbose`, or given an
   * explicit value (`--verbose=false`); anything else takes a value, either
   * `--name=value` or `--name value`.
   *
   * ## Short aliases
   *
   * A flag names its own short forms through `.meta({ aliases: [...] })`,
   * beside the schema it aliases rather than in a second map, so a flag
   * cannot be renamed without its alias moving too:
   *
   * ```ts
   * $command({
   *   flags: z.object({
   *     verbose: z
   *       .boolean()
   *       .meta({ aliases: ["v"] })
   *       .describe("Print every step")
   *       .optional(),
   *   }),
   *   handler: ({ flags }) => {
   *     // `-v`, `--verbose` and `--verbose=true` all arrive here as
   *     // `flags.verbose === true`.
   *   },
   * });
   * ```
   *
   * `.meta({ alias: "v" })` is accepted for a single one. Aliases are
   * metadata, so they never change the inferred type: the handler still reads
   * `flags.verbose`, whichever spelling the caller typed.
   *
   * ⚠️ An alias is matched by name, not by length: `-v` and `--v` are the
   * same flag, and a two-letter alias is legal. What it must not do is
   * collide with another flag's key or alias in the same command - the first
   * match in declaration order wins, silently.
   *
   * This is not the same thing as {@link aliases}, which names the COMMAND.
   */
  flags?: T;

  /**
   * A Zod object schema defining required environment variables.
   *
   * Environment variables are validated before the handler runs (fail fast).
   * They are displayed in the help output under "Env:" section.
   *
   * @example
   * ```ts
   * $command({
   *   env: z.object({
   *     VERCEL_TOKEN: z.text({ description: "Vercel API token" }),
   *     VERCEL_ORG_ID: z.text({ description: "Organization ID" }).optional(),
   *   }),
   *   handler: async ({ env }) => {
   *     // env.VERCEL_TOKEN is typed & guaranteed to exist
   *     console.log(env.VERCEL_TOKEN);
   *   }
   * })
   * ```
   */
  env?: E;

  /**
   * An optional Zod schema defining the arguments for the command.
   *
   * @example
   * args: z.text()
   * my-cli command <arg1: string>
   *
   * args: z.text().optional()
   * my-cli command [arg1: string]
   *
   * args: z.tuple([z.text(), z.number()])
   * my-cli command <arg1: string> <arg2: number>
   *
   * args: z.tuple([z.text(), z.number().optional()])
   * my-cli command <arg1: string> [arg2: number]
   *
   * args: z.array(z.text())
   * my-cli command [arg1...]
   */
  args?: A;

  /**
   * Marks this command as the root command.
   * Equivalent to setting name to an empty string "".
   */
  root?: boolean;

  /**
   * Run this command's handler BEFORE the specified target command.
   *
   * Pre-hooks are not listed in help.
   * They receive the same parsed flags and args as the target command.
   *
   * @example
   * ```ts
   * class BuildCommands {
   *   prebuild = $command({
   *     pre: "build",
   *     handler: async ({ run }) => {
   *       await run("cleaning dist folder...", () => fs.rm("dist"));
   *     }
   *   });
   *
   *   build = $command({
   *     name: "build",
   *     handler: async () => { ... }
   *   });
   * }
   * ```
   */
  pre?: string;

  /**
   * Run this command's handler AFTER the specified target command.
   *
   * Post-hooks are not listed in help.
   * They receive the same parsed flags and args as the target command.
   *
   * @example
   * ```ts
   * class BuildCommands {
   *   build = $command({
   *     name: "build",
   *     handler: async () => { ... }
   *   });
   *
   *   postbuild = $command({
   *     post: "build",
   *     handler: async ({ run }) => {
   *       await run("generating checksums...", generateChecksums);
   *     }
   *   });
   * }
   * ```
   */
  post?: string;

  /**
   * If true, this command will be hidden from the help output.
   */
  hide?: boolean;

  /**
   * Ensure only one run of this command executes at a time on the machine.
   *
   * A second process running the same command waits its turn in a
   * first-in-first-out queue rather than failing, and reports who holds the
   * slot while it waits. The slot covers the pre-hooks, the handler and the
   * post-hooks as one unit.
   *
   * `true` derives the key from the package name at the command's root plus
   * the command name, so several checkouts of one project (git worktrees, for
   * instance) share a slot while unrelated projects never block each other.
   * Pass a string to set the key explicitly, which is also how two commands
   * share one slot.
   *
   * ## A key that depends on the flags
   *
   * Pass a function to decide per invocation, once the flags, args and env
   * have been parsed. Returning `undefined` takes no slot at all, which is how
   * one command offers both a serialised lane and a concurrent one without
   * splitting into two commands:
   *
   * ```ts
   * verify = $command({
   *   flags: z.object({ fast: z.boolean().optional() }),
   *   exclusive: ({ flags }) => (flags.fast ? undefined : true),
   *   handler: async ({ run }) => {
   *     await run("yarn test");
   *   }
   * });
   * ```
   *
   * ## Reentrancy
   *
   * Claims nest. A command already holding a key that acquires the same key
   * again takes no second ticket and does not queue behind itself; only the
   * outermost release frees the slot.
   *
   * The queue covers one machine, not a cluster. Set `ALEPHA_NO_EXCLUSIVE=1`
   * to bypass it.
   *
   * @example
   * ```ts
   * verify = $command({
   *   exclusive: true,
   *   handler: async ({ run }) => {
   *     await run("yarn test");
   *   }
   * });
   * ```
   */
  exclusive?:
    | boolean
    | string
    | ((
        context: CommandExclusiveContext<T, A, E, TUse>,
      ) => boolean | string | undefined);

  /**
   * Report each `run` step of this command, with its state, its duration and
   * its last output lines, to the file the `ALEPHA_PROGRESS_FILE` environment
   * variable names. A program watching that file can show the run while it
   * goes on. Nothing is written when the variable is not set.
   *
   * Call `run.plan([...])` first to name the steps before they start.
   *
   * @example
   * ```ts
   * verify = $command({
   *   progress: true,
   *   handler: async ({ run }) => {
   *     await run("yarn lint");
   *     await run("yarn test");
   *   }
   * });
   * ```
   */
  progress?: boolean;

  /**
   * Adds a `--mode, -m` flag to load environment files.
   *
   * When enabled:
   * - Loads `.env` and `.env.local` by default
   * - With `--mode production`, also loads `.env.production` and `.env.production.local`
   * - The mode value is exposed in the handler as `mode: string | undefined`
   *
   * Set to `true` to enable with no default, or a string to set a default mode.
   *
   * This follows Vite's environment loading convention.
   * @see https://vite.dev/guide/env-and-mode
   *
   * @example
   * ```ts
   * // No default mode
   * build = $command({
   *   mode: true,
   *   handler: async ({ mode }) => {
   *     console.log(`Building for ${mode ?? 'development'}...`);
   *   }
   * });
   *
   * // Default mode "production"
   * deploy = $command({
   *   mode: "production",
   *   handler: async ({ mode }) => {
   *     console.log(`Deploying for ${mode}...`); // always defined
   *   }
   * });
   * ```
   *
   * Usage:
   * - `cli build` - loads .env (mode = undefined)
   * - `cli build --mode production` - loads .env and .env.production
   * - `cli deploy` - loads .env and .env.production (default mode)
   * - `cli deploy --mode staging` - loads .env and .env.staging
   */
  mode?: boolean | string;

  /**
   * Child commands (subcommands) for this command.
   *
   * When children are defined, the command becomes a parent command that
   * can be invoked with space-separated subcommands:
   *
   * @example
   * ```ts
   * class DeployCommands {
   *   // Subcommands
   *   vercel = $command({
   *     description: "Deploy to Vercel",
   *     handler: async () => { ... }
   *   });
   *
   *   cloudflare = $command({
   *     description: "Deploy to Cloudflare",
   *     handler: async () => { ... }
   *   });
   *
   *   // Parent command with children
   *   deploy = $command({
   *     description: "Deploy the application",
   *     children: [this.vercel, this.cloudflare],
   *     handler: async () => {
   *       // Called when "deploy" is invoked without subcommand
   *       console.log("Available: deploy vercel, deploy cloudflare");
   *     }
   *   });
   * }
   * ```
   *
   * This allows CLI usage like:
   * - `cli deploy vercel` - runs the vercel subcommand
   * - `cli deploy cloudflare` - runs the cloudflare subcommand
   * - `cli deploy` - runs the parent handler (shows available subcommands)
   * - `cli deploy --help` - shows help with all available subcommands
   */
  children?: CommandPrimitive<any, any>[];
}

// ---------------------------------------------------------------------------------------------------------------------

export class CommandPrimitive<
  T extends ZObject = ZObject,
  A extends ZType = ZType,
  E extends ZObject = ZObject,
> extends PipelinePrimitive<
  CommandPrimitiveOptions<T, A, E, readonly Middleware[]>
> {
  /**
   * `boot` for the pure controller rule: read by CliProvider at run.
   */
  public static override readonly side: PrimitiveSide = "boot";

  /**
   * The command's own flags and those its middlewares declare.
   */
  public get flags(): ZObject {
    return this.resolvedFlags;
  }

  protected resolvedFlags: ZObject = this.resolveFlags();
  public readonly env = this.options.env ?? z.object({});
  public readonly aliases = this.options.aliases ?? [];

  /**
   * A middleware may declare flags, so a new `use` (or `flags`) resolves them
   * again.
   */
  public override override(
    partial: Partial<CommandPrimitiveOptions<T, A, E, readonly Middleware[]>>,
  ): this {
    super.override(partial);
    this.resolvedFlags = this.resolveFlags();
    return this;
  }

  protected resolveFlags(): ZObject {
    const middlewareFlags: ZObject[] = [];
    for (const mw of this.options.use ?? []) {
      const extra = getCommandMiddlewareFlags(mw);
      if (extra) {
        middlewareFlags.push(extra);
      }
    }
    if (middlewareFlags.length === 0) {
      return this.options.flags ?? z.object({});
    }
    const shape: Record<string, ZType> = {};
    for (const extra of middlewareFlags) {
      Object.assign(shape, extra.shape);
    }
    if (this.options.flags) {
      Object.assign(shape, this.options.flags.shape);
    }
    return z.object(shape);
  }

  protected onInit() {
    if (this.options.pre || this.options.post) {
      this.options.hide ??= true;
    }
  }

  public get name(): string {
    if (this.options.root) {
      return "";
    }
    if (this.options.pre) {
      return `pre${this.options.pre}`;
    }
    if (this.options.post) {
      return `post${this.options.post}`;
    }
    return this.options.name ?? `${this.config.propertyKey}`;
  }

  /**
   * Get the child commands (subcommands) for this command.
   */
  public get children(): CommandPrimitive<any, any>[] {
    return this.options.children ?? [];
  }

  /**
   * Check if this command has child commands (is a parent command).
   */
  public get hasChildren(): boolean {
    return this.children.length > 0;
  }

  /**
   * Find a child command by name or alias.
   */
  public findChild(name: string): CommandPrimitive<any, any> | undefined {
    return this.children.find(
      (child) => child.name === name || child.aliases.includes(name),
    );
  }
}

$command[KIND] = CommandPrimitive;

// ---------------------------------------------------------------------------------------------------------------------

/**
 * What a function-form `exclusive` gets to decide from.
 *
 * The parsed inputs and nothing else. It is evaluated before the slot is
 * claimed, so `run`, `ask` and the rest of the handler's toolbox are
 * deliberately absent: a key must be a pure function of the invocation, or two
 * processes computing it would not agree on which queue they are in.
 */
export type CommandExclusiveContext<
  T extends ZObject,
  A extends ZType = ZType,
  E extends ZObject = ZObject,
  TUse extends readonly Middleware[] = [],
> = {
  flags: Infer<T>;
  args: Infer<A>;
  env: Infer<E>;

  /**
   * The root directory where the command is executed.
   */
  root: string;
} & (MiddlewareProvides<TUse> extends { flags: infer F }
  ? { flags: F }
  : unknown);

export type CommandHandlerArgs<
  T extends ZObject,
  A extends ZType = ZType,
  E extends ZObject = ZObject,
  TUse extends readonly Middleware[] = [],
> = CommandHandlerBaseArgs<T, A, E> & MiddlewareProvides<TUse>;

export interface CommandHandlerBaseArgs<
  T extends ZObject,
  A extends ZType = ZType,
  E extends ZObject = ZObject,
> {
  flags: Infer<T>;
  args: Infer<A>;
  env: Infer<E>;
  run: RunnerMethod;
  ask: AskMethods;
  glob: typeof glob;
  fs: typeof fs;

  /**
   * The root directory where the command is executed.
   */
  root: string;

  /**
   * Display help for the current command.
   *
   * Useful for parent commands with children to show available subcommands
   * when invoked without a specific subcommand.
   *
   * @example
   * ```ts
   * deploy = $command({
   *   children: [this.vercel, this.cloudflare],
   *   handler: async ({ help }) => {
   *     help(); // Shows available subcommands
   *   }
   * });
   * ```
   */
  help: () => void;

  /**
   * Write a line of output to stdout.
   *
   * Output is what the command *produces*; the logger is for what it
   * *reports*. Anything a caller might pipe, parse or redirect belongs here
   * (a version string, a rendered table, a generated config), while progress
   * and diagnostics stay with `$logger`.
   *
   * Going through the logger instead is what made `alepha --version` return
   * `18:21:36 I Alepha v0.24.0` with colour codes: a timestamped log line
   * whose very shape changed with `LOG_FORMAT`, an environment variable the
   * calling script does not control.
   *
   * Colour is stripped automatically when stdout is not a TTY, so a coloured
   * string here is still safe to pipe.
   *
   * @example
   * ```ts
   * version = $command({
   *   handler: async ({ print }) => {
   *     print("0.24.0"); // `cli --version | cat` yields exactly "0.24.0"
   *   }
   * });
   * ```
   */
  print: (message?: string) => void;

  /**
   * The current execution mode (e.g., "development", "production", "staging").
   *
   * Use --mode flag to set this value when running the command.
   */
  mode?: string;
}
