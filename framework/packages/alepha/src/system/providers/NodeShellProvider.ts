import { type ChildProcess, exec, spawn } from "node:child_process";
import { dirname, join } from "node:path";

import { $inject, Alepha, AlephaError } from "alepha";
import { $logger } from "alepha/logger";

import { FileSystemProvider } from "./FileSystemProvider.ts";
import type {
  ShellCommandResult,
  ShellProvider,
  ShellRunOptions,
} from "./ShellProvider.ts";

// ---------------------------------------------------------------------------------------------------------------------

/**
 * Node.js implementation of ShellProvider.
 *
 * Executes shell commands using Node.js child_process module.
 * Supports binary resolution from node_modules/.bin for local packages.
 */
export class NodeShellProvider implements ShellProvider {
  protected readonly log = $logger();
  protected readonly alepha = $inject(Alepha);
  protected readonly fs = $inject(FileSystemProvider);

  /**
   * Run a shell command or binary.
   */
  public async run(
    command: string | string[],
    options: ShellRunOptions = {},
  ): Promise<string> {
    const { resolve = false, capture = false, root, stdin } = options;
    const cwd = root ?? process.cwd();
    const isArgv = Array.isArray(command);

    let printed = isArgv ? command.join(" ") : command;
    for (const secret of options.redact ?? []) {
      if (secret) printed = printed.replaceAll(secret, "***");
    }
    this.log.debug(`Shell: ${printed}`, {
      cwd,
      resolve,
      capture,
    });

    let executable: string;
    let args: string[];

    if (isArgv) {
      if (command.length === 0) {
        throw new AlephaError("Cannot run an empty argv array");
      }
      [executable, ...args] = command;
      if (resolve) {
        executable = await this.resolveExecutable(executable, cwd);
      }
      if (capture) {
        // Argv form never touches a shell: args are passed verbatim.
        return this.throwOnFailure(
          await this.argvResult(executable, args, { ...options, cwd }),
        );
      }
      return this.execInherit(executable, args, { ...options, cwd });
    }

    if (stdin !== undefined) {
      throw new AlephaError(
        'stdin requires the argv-array form: run(["cmd", "arg"], { stdin }). ' +
          "The string form is parsed and re-quoted for a shell, so there is no " +
          "pipe to attach, and dropping the data quietly would be worse.",
      );
    }

    const tokens = this.parseTokens(command);
    if (resolve) {
      const [bin, ...rest] = tokens;
      executable = await this.resolveExecutable(bin, cwd);
      args = rest;
    } else {
      [executable, ...args] = tokens;
    }

    if (capture) {
      return this.throwOnFailure(
        await this.shellResult(executable, args, { ...options, cwd }),
      );
    }

    return this.execInherit(executable, args, { ...options, cwd });
  }

  /**
   * Run a command and return its full outcome instead of throwing on a
   * non-zero exit.
   */
  public async capture(
    command: string | string[],
    options: ShellRunOptions = {},
  ): Promise<ShellCommandResult> {
    const { resolve = false, root, stdin } = options;
    const cwd = root ?? process.cwd();

    if (Array.isArray(command)) {
      if (command.length === 0) {
        throw new AlephaError("Cannot run an empty argv array");
      }
      let [executable, ...args] = command;
      if (resolve) {
        executable = await this.resolveExecutable(executable, cwd);
      }
      return this.argvResult(executable, args, { ...options, cwd });
    }

    if (stdin !== undefined) {
      throw new AlephaError(
        'stdin requires the argv-array form: capture(["cmd", "arg"], { stdin }).',
      );
    }

    let [executable, ...args] = this.parseTokens(command);
    if (resolve) {
      executable = await this.resolveExecutable(executable, cwd);
    }
    return this.shellResult(executable, args, { ...options, cwd });
  }

  /**
   * Normalises the `stdin` option to bytes.
   *
   * A string is encoded as UTF-8; a `Uint8Array` is passed through untouched,
   * which is what lets a gzip artifact survive the trip.
   */
  protected toStdinBytes(stdin: Uint8Array | string): Uint8Array {
    return typeof stdin === "string" ? new TextEncoder().encode(stdin) : stdin;
  }

  /**
   * Writes the bytes and closes the stream.
   *
   * Closing is the load-bearing half: a child reading to EOF (`ssh` feeding a
   * request body, `bay apps deploy -` copying to a temp file) never finishes
   * without it, and the symptom is a deploy that hangs rather than fails.
   *
   * EPIPE is swallowed on purpose: a command that exits before reading all its
   * input has not failed *here*, and the exit code below is the real verdict.
   */
  protected writeStdin(
    proc: { stdin: NodeJS.WritableStream | null },
    stdin: Uint8Array | string,
  ): void {
    if (!proc.stdin) {
      return;
    }
    proc.stdin.on("error", () => {});
    proc.stdin.write(this.toStdinBytes(stdin));
    proc.stdin.end();
  }

  /**
   * Execute command with inherited stdio (streams to terminal).
   */
  protected async execInherit(
    executable: string,
    args: string[],
    options: ShellRunOptions & { cwd: string },
  ): Promise<string> {
    const isWindows = process.platform === "win32";
    // Only stdin changes: stdout and stderr keep going straight to the
    // terminal, which is the whole reason a caller chose this path.
    const stdio: Array<"pipe" | "inherit"> =
      options.stdin === undefined
        ? ["inherit", "inherit", "inherit"]
        : ["pipe", "inherit", "inherit"];

    // On Windows, use shell mode with a single command string to avoid
    // Node.js DEP0190 deprecation warning about unescaped args with shell: true
    const proc = isWindows
      ? spawn(this.buildShellCommand(executable, args), [], {
          stdio,
          cwd: options.cwd,
          shell: true,
          env: this.childEnv(options),
        })
      : spawn(executable, args, {
          stdio,
          cwd: options.cwd,
          detached: this.needsProcessGroup(options),
          env: this.childEnv(options),
        });

    if (options.stdin !== undefined) {
      this.writeStdin(proc, options.stdin);
    }

    return new Promise<string>((resolve, reject) => {
      let timedOut = false;
      let aborted = false;

      const timer = options.timeout
        ? setTimeout(() => {
            timedOut = true;
            this.killTree(proc);
          }, options.timeout)
        : undefined;

      const abortSignal = this.killSignal(options);
      const onAbort = () => {
        aborted = true;
        this.killTree(proc);
      };
      if (abortSignal?.aborted) {
        onAbort();
      } else {
        abortSignal?.addEventListener("abort", onAbort, { once: true });
      }

      const cleanup = () => {
        if (timer) clearTimeout(timer);
        abortSignal?.removeEventListener("abort", onAbort);
      };

      proc.on("exit", (code, signal) => {
        cleanup();
        if (timedOut) {
          reject(
            new AlephaError(`Command timed out after ${options.timeout}ms`),
          );
        } else if (aborted) {
          reject(this.abortedError(abortSignal));
        } else if (signal != null) {
          // `code` is null when the child was killed by a signal: that is a
          // failure (SIGKILL, SIGSEGV, OOM), not a success.
          reject(new AlephaError(`Command killed by signal ${signal}`));
        } else if (code === 0 || code === null) {
          resolve("");
        } else {
          reject(new AlephaError(`Command exited with code ${code}`));
        }
      });
      proc.on("error", (err) => {
        cleanup();
        reject(err);
      });
    });
  }

  /**
   * Build a shell command string where every argument stays literal.
   *
   * POSIX: single-quote escaping (`'...'` with `'\''` for embedded quotes):
   * nothing expands inside single quotes, so `;`, backticks, `$(...)`, `|`
   * and friends cannot break out of an argument.
   * Windows (cmd.exe): double-quote escaping.
   */
  protected buildShellCommand(executable: string, args: string[]): string {
    const isWindows = process.platform === "win32";

    const escapeForShell = isWindows
      ? (str: string): string => {
          if (/[\s"&|<>^()]/.test(str)) {
            return `"${str.replace(/"/g, '\\"')}"`;
          }
          return str;
        }
      : (str: string): string => {
          if (/^[\w./:=@%,+-]+$/.test(str)) {
            return str;
          }
          return `'${str.replaceAll("'", `'\\''`)}'`;
        };

    return [escapeForShell(executable), ...args.map(escapeForShell)].join(" ");
  }

  /**
   * String-form capture engine: a real shell consumes the escaping built by
   * {@link buildShellCommand}.
   *
   * This is the override point for runtimes with their own spawner (Bun):
   * they receive the PARSED argv, never the escaped string, so they cannot
   * corrupt it by re-parsing.
   */
  protected shellResult(
    executable: string,
    args: string[],
    options: ShellRunOptions & { cwd: string },
  ): Promise<ShellCommandResult> {
    const isWindows = process.platform === "win32";
    const command = this.buildShellCommand(executable, args);
    const proc = isWindows
      ? spawn(command, [], {
          cwd: options.cwd,
          shell: true,
          env: this.captureEnv(options),
        })
      : spawn("/bin/sh", ["-c", command], {
          cwd: options.cwd,
          detached: this.needsProcessGroup(options),
          env: this.captureEnv(options),
        });

    return this.captureProcess(proc, options);
  }

  /**
   * Argv-form capture engine: no shell involved.
   */
  protected argvResult(
    executable: string,
    args: string[],
    options: ShellRunOptions & { cwd: string },
  ): Promise<ShellCommandResult> {
    const proc = spawn(executable, args, {
      cwd: options.cwd,
      detached: this.needsProcessGroup(options),
      env: this.captureEnv(options),
    });

    if (options.stdin !== undefined) {
      this.writeStdin(proc, options.stdin);
    }

    return this.captureProcess(proc, options);
  }

  /**
   * The signal that kills the child: the explicit `signal` composed with the
   * ambient one (#E85), so a command started for a request, a job or a CLI
   * command stops with it.
   *
   * Only the explicit one decides the process group (see
   * {@link needsProcessGroup}): the ambient signal is always there, and
   * making every child a group leader would stop an interactive command
   * (a `wrangler login`) on SIGTTIN. Without a group the kill reaches the
   * child itself.
   */
  protected killSignal(options: ShellRunOptions): AbortSignal | undefined {
    const ambient = this.alepha.context.signal;
    if (!options.signal || options.signal === ambient) {
      return ambient;
    }
    return AbortSignal.any([options.signal, ambient]);
  }

  /**
   * The error an aborted command rejects with: it carries the signal's
   * reason as its `cause`, so `alepha.context.isAbortError` sees an abort.
   */
  protected abortedError(signal: AbortSignal | undefined): AlephaError {
    return new AlephaError("Command aborted", { cause: signal?.reason });
  }

  /**
   * Whether this child should lead its own process group.
   *
   * Only when we might have to kill it. A detached child is in a different
   * process group from the terminal, so anything that reads stdin (a
   * `wrangler login`, a `gh auth login`, an npm prompt) would be stopped by
   * SIGTTIN instead of reading. Those commands never carry a timeout or a
   * signal, so gating on "can we be asked to kill this?" gives the group
   * exactly where it is needed and nowhere else.
   */
  protected needsProcessGroup(options: ShellRunOptions): boolean {
    if (process.platform === "win32") {
      return false;
    }
    return options.timeout !== undefined || options.signal !== undefined;
  }

  /**
   * Kill the whole process group, not just the pid we hold.
   *
   * A shell-form command spawns children of its own (a `vite`, a `tsc`, a
   * `docker compose`) and signalling the shell alone leaves them running
   * detached, still holding the port or the lock the caller timed out
   * waiting for. Signalling the negative pid reaches the group the child
   * leads; when it does not lead one (see `needsProcessGroup`) this falls
   * back to the child itself, which is the old behaviour.
   *
   * Windows has no process groups, so the tree is walked by `taskkill /T`.
   */
  protected killTree(proc: ChildProcess, signal: NodeJS.Signals = "SIGTERM") {
    const pid = proc.pid;
    if (pid === undefined) {
      return;
    }

    if (process.platform === "win32") {
      spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
        stdio: "ignore",
      }).on("error", () => {});
      return;
    }

    try {
      process.kill(-pid, signal);
    } catch {
      try {
        proc.kill(signal);
      } catch {
        // Already gone.
      }
    }
  }

  /**
   * Buffer both streams of a spawned child and settle on the capture
   * contract.
   *
   * This is `exec`/`execFile` reimplemented, for one reason: neither of them
   * forwards `detached` to `spawn`, so a child could never lead a process
   * group and a timeout could only ever reach the shell.
   */
  protected captureProcess(
    proc: ChildProcess,
    options: ShellRunOptions,
  ): Promise<ShellCommandResult> {
    return new Promise<ShellCommandResult>((resolve, reject) => {
      const maxBuffer = 50 * 1024 * 1024;
      const chunks = { stdout: [] as Buffer[], stderr: [] as Buffer[] };
      // One per stream: a character split across two chunks is decoded whole.
      const decoders = { stdout: new TextDecoder(), stderr: new TextDecoder() };
      let size = 0;
      let timedOut = false;
      let aborted = false;
      let overflowed = false;
      let settled = false;

      const collect = (stream: "stdout" | "stderr") => (chunk: Buffer) => {
        if (overflowed) return;
        size += chunk.length;
        if (size > maxBuffer) {
          overflowed = true;
          this.killTree(proc, "SIGKILL");
          return;
        }
        chunks[stream].push(chunk);
        options.onOutput?.(decoders[stream].decode(chunk, { stream: true }));
      };

      proc.stdout?.on("data", collect("stdout"));
      proc.stderr?.on("data", collect("stderr"));

      const timer = options.timeout
        ? setTimeout(() => {
            timedOut = true;
            this.killTree(proc);
          }, options.timeout)
        : undefined;

      const abortSignal = this.killSignal(options);
      const onAbort = () => {
        aborted = true;
        this.killTree(proc);
      };
      if (abortSignal?.aborted) {
        onAbort();
      } else {
        abortSignal?.addEventListener("abort", onAbort, { once: true });
      }

      const cleanup = () => {
        if (timer) clearTimeout(timer);
        abortSignal?.removeEventListener("abort", onAbort);
      };

      const settle = (fn: () => void) => {
        if (settled) return;
        settled = true;
        cleanup();
        fn();
      };

      proc.on("error", (error) =>
        settle(() => {
          // Spawn-level failure (ENOENT, EACCES): attach both streams so
          // callers (e.g. the CLI Runner) can surface the full output.
          const wrapped = new AlephaError(`Command failed: ${error.message}`, {
            cause: error,
          });
          (wrapped as any).stdout = Buffer.concat(chunks.stdout).toString(
            "utf-8",
          );
          (wrapped as any).stderr = Buffer.concat(chunks.stderr).toString(
            "utf-8",
          );
          reject(wrapped);
        }),
      );

      proc.on("close", (code, signal) =>
        settle(() => {
          const stdout = Buffer.concat(chunks.stdout).toString("utf-8");
          const stderr = Buffer.concat(chunks.stderr).toString("utf-8");

          if (aborted) {
            reject(this.abortedError(abortSignal));
            return;
          }
          if (timedOut) {
            reject(
              new AlephaError(`Command timed out after ${options.timeout}ms`),
            );
            return;
          }
          if (overflowed) {
            reject(new AlephaError("Command output exceeded maxBuffer"));
            return;
          }
          // An exit code (any exit code) RESOLVES; only "the command never
          // ran to completion on its own terms" rejects.
          if (code !== null) {
            resolve({ stdout, stderr, exitCode: code });
            return;
          }
          reject(new AlephaError(`Command killed by signal ${signal}`));
        }),
      );
    });
  }

  /**
   * Child environment for capture paths.
   *
   * `LOG_FORMAT=pretty` keeps captured Alepha subcommand output readable;
   * the caller's `env` can still override it.
   */
  protected captureEnv(
    options: ShellRunOptions & { cwd: string },
  ): NodeJS.ProcessEnv {
    return this.childEnv(options, { LOG_FORMAT: "pretty" });
  }

  /**
   * A child's environment: the process's own, the project's `PATH`, then
   * `defaults`, then the caller's `env`, where a key set to `undefined` is
   * removed rather than passed on.
   */
  protected childEnv(
    options: ShellRunOptions & { cwd: string },
    defaults: Record<string, string> = {},
  ): Record<string, string> {
    const env: Record<string, string | undefined> = {
      ...process.env,
      PATH: this.localBinPath(options.cwd),
      ...defaults,
      ...options.env,
    };
    for (const key of Object.keys(env)) {
      if (env[key] === undefined) {
        delete env[key];
      }
    }
    return env as Record<string, string>;
  }

  /**
   * Converts a capture result into `run()`'s throwing contract: non-zero
   * exit throws, with both streams attached for the caller to surface.
   */
  protected throwOnFailure(result: ShellCommandResult): string {
    if (result.exitCode !== 0) {
      const err = new AlephaError(
        `Command exited with code ${result.exitCode}: ${
          result.stderr || result.stdout
        }`,
      );
      (err as any).stdout = result.stdout;
      (err as any).stderr = result.stderr;
      throw err;
    }
    return result.stdout;
  }

  /**
   * Resolve executable path from node_modules/.bin.
   *
   * Search order:
   * 1. Local: node_modules/.bin/
   * 2. Pnpm nested: node_modules/alepha/node_modules/.bin/
   * 3. Monorepo: every parent directory, up to the filesystem root
   */
  protected async resolveExecutable(
    name: string,
    root: string,
  ): Promise<string> {
    const isWindows = process.platform === "win32";
    // On Windows, try .cmd first (npm scripts), then .exe, then no extension
    const suffixes = isWindows ? [".cmd", ".exe", ""] : [""];

    for (const suffix of suffixes) {
      // 1. Local node_modules
      let execPath = await this.findExecutable(
        root,
        `node_modules/.bin/${name}${suffix}`,
      );
      if (execPath) return execPath;

      // 2. Pnpm nested (alepha's own node_modules)
      execPath = await this.findExecutable(
        root,
        `node_modules/alepha/node_modules/.bin/${name}${suffix}`,
      );
      if (execPath) return execPath;

      // 3. Monorepo: every parent directory
      for (const parentDir of this.ancestors(root)) {
        execPath = await this.findExecutable(
          parentDir,
          `node_modules/.bin/${name}${suffix}`,
        );
        if (execPath) return execPath;
      }
    }

    throw new AlephaError(
      `Could not find executable for '${name}'. Make sure the package is installed.`,
    );
  }

  /**
   * The same directories {@link resolveExecutable} searches, as a PATH prefix
   * for child processes.
   *
   * npm and yarn both do this for the scripts they run, and a command shelled
   * out from a task expects the same thing: `alepha`, `vite` or `tsc` should
   * mean the project's copy. Without it the child inherits a bare PATH and any
   * globally installed binary of the same name wins.
   *
   * That is not hypothetical. `alepha verify` shells `alepha clean`, and on a
   * machine with a global `alepha` the child was a different install
   * altogether, which surfaced as `MissingContextError: Did you forget to call
   * Alepha.create()?`, naming neither the PATH nor the binary that actually
   * ran.
   *
   * Note this changes LOOKUP only. Every token of the command is still a
   * literal argument: shell operators like `&&` do not compose here (see
   * `shellStringContract.spec.ts`); callers that want a pipeline must ask
   * for a shell explicitly (`["sh", "-c", "a | b"]`).
   */
  protected localBinPath(root: string): string {
    const separator = process.platform === "win32" ? ";" : ":";
    // `node:path`, not the injected `FileSystemProvider`: this runs on every
    // single shell call, and it is pure string math that touches no disk.
    // Going through the provider made `fs` a hard requirement of the plain
    // `run()` path, where it had only ever been needed under `resolve: true`.
    const dirs = [
      join(root, "node_modules/.bin"),
      join(root, "node_modules/alepha/node_modules/.bin"),
    ];

    for (const parentDir of this.ancestors(root)) {
      dirs.push(join(parentDir, "node_modules/.bin"));
    }

    // Existence is not checked: this runs on every shell call, a missing entry
    // in PATH is harmless, and the directory may be created between this call
    // and the child's lookup.
    return [...dirs, process.env.PATH ?? ""].join(separator);
  }

  /**
   * Every parent directory of `root`, nearest first, up to the filesystem
   * root: where Node itself looks for `node_modules`.
   *
   * It stopped at three levels until a repository holding several products
   * put an app at `framework/apps/examples/shop`, four below the one install
   * (#Q2765), and the shop's deploy could no longer find `alepha`.
   */
  protected ancestors(root: string): string[] {
    const dirs: string[] = [];
    let dir = join(root);
    for (let parent = dirname(dir); parent !== dir; parent = dirname(dir)) {
      dirs.push(parent);
      dir = parent;
    }
    return dirs;
  }

  /**
   * Check if executable exists at path.
   */
  protected async findExecutable(
    root: string,
    relativePath: string,
  ): Promise<string | undefined> {
    const fullPath = this.fs.join(root, relativePath);
    if (await this.fs.exists(fullPath)) {
      return fullPath;
    }
    return undefined;
  }

  /**
   * Check if a command is installed and available in the system PATH.
   */
  public isInstalled(command: string): Promise<boolean> {
    // The name is interpolated into a shell string below: refuse anything
    // that isn't a plain command name rather than letting metacharacters run.
    if (!/^[\w.-]+$/.test(command)) {
      return Promise.resolve(false);
    }

    return new Promise((resolve) => {
      const check =
        process.platform === "win32"
          ? `where ${command}`
          : `command -v ${command}`;
      exec(check, (error) => resolve(!error));
    });
  }

  /**
   * {@link parseCommand}, refusing a command with no token: a blank string
   * used to run `sh -c ""` (exit 0) with `capture`, and `spawn(undefined)`
   * without it.
   */
  protected parseTokens(command: string): string[] {
    const tokens = this.parseCommand(command);
    if (tokens.length === 0) {
      throw new AlephaError("Cannot run an empty command");
    }
    return tokens;
  }

  /**
   * Parse a command string into executable and arguments, split on any
   * whitespace outside quotes (newlines included).
   *
   * Handles quoted arguments properly for paths with spaces.
   * Supports both single and double quotes.
   */
  protected parseCommand(command: string): string[] {
    const result: string[] = [];
    let current = "";
    let inQuote: string | null = null;
    // An empty quoted string (`""`) is an argument; tracking "is there a
    // token" rather than "is current non-empty" keeps it.
    let hasToken = false;

    for (let i = 0; i < command.length; i++) {
      const char = command[i];

      if (inQuote) {
        if (char === inQuote) {
          inQuote = null;
        } else {
          current += char;
        }
      } else if (char === '"' || char === "'") {
        inQuote = char;
        hasToken = true;
      } else if (/\s/.test(char)) {
        if (hasToken) {
          result.push(current);
          current = "";
          hasToken = false;
        }
      } else {
        current += char;
        hasToken = true;
      }
    }

    if (hasToken) {
      result.push(current);
    }

    return result;
  }
}
