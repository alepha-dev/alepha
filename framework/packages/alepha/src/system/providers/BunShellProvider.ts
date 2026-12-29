import { AlephaError } from "alepha";

import { NodeShellProvider } from "./NodeShellProvider.ts";
import type { ShellCommandResult, ShellRunOptions } from "./ShellProvider.ts";

// ---------------------------------------------------------------------------------------------------------------------

/**
 * Bun implementation of ShellProvider.
 *
 * Executes shell commands using Bun's native `Bun.spawn` and `Bun.which`,
 * skipping the `node:child_process` compatibility layer for better performance.
 *
 * Inherits executable resolution (`node_modules/.bin` walk) and command parsing
 * from `NodeShellProvider`. Both capture engines receive PARSED argv (never an
 * escaped shell string), so quoting survives intact.
 */
export class BunShellProvider extends NodeShellProvider {
  /**
   * Execute command with inherited stdio (streams to terminal).
   */
  protected override async execInherit(
    executable: string,
    args: string[],
    options: ShellRunOptions & { cwd: string },
  ): Promise<string> {
    const proc = Bun.spawn([executable, ...args], {
      cwd: options.cwd,
      // Same PATH prefix as the node engine (without it, a globally
      // installed binary shadows the project's own copy on Bun only), and the
      // same removal of a key the caller set to `undefined`.
      env: this.childEnv(options),
      stdout: "inherit",
      stderr: "inherit",
      // `Bun.spawn` takes a TypedArray directly and closes the stream itself,
      // so there is no equivalent of the write-then-end dance above.
      stdin:
        options.stdin === undefined
          ? "inherit"
          : this.toStdinBytes(options.stdin),
    });

    const { timedOut, aborted, cleanup } = this.armKillSwitches(proc, options);
    const code = await proc.exited;
    cleanup();

    if (timedOut()) {
      throw new AlephaError(`Command timed out after ${options.timeout}ms`);
    }
    if (aborted()) {
      throw this.abortedError(this.killSignal(options));
    }
    if (code !== 0) {
      throw new AlephaError(`Command exited with code ${code}`);
    }
    return "";
  }

  /**
   * Both capture engines route through `Bun.spawn` with plain argv.
   */
  protected override shellResult(
    executable: string,
    args: string[],
    options: ShellRunOptions & { cwd: string },
  ): Promise<ShellCommandResult> {
    return this.bunResult(executable, args, options);
  }

  protected override argvResult(
    executable: string,
    args: string[],
    options: ShellRunOptions & { cwd: string },
  ): Promise<ShellCommandResult> {
    return this.bunResult(executable, args, options);
  }

  /**
   * Capture engine: spawn, collect both streams, report the exit code.
   */
  protected async bunResult(
    executable: string,
    args: string[],
    options: ShellRunOptions & { cwd: string },
  ): Promise<ShellCommandResult> {
    let proc: ReturnType<typeof Bun.spawn>;
    try {
      proc = Bun.spawn([executable, ...args], {
        cwd: options.cwd,
        env: this.captureEnv(options),
        stdout: "pipe",
        stderr: "pipe",
        stdin:
          options.stdin === undefined
            ? undefined
            : this.toStdinBytes(options.stdin),
      });
    } catch (cause) {
      throw new AlephaError(`Command failed: ${executable}`, { cause });
    }

    const { timedOut, aborted, cleanup } = this.armKillSwitches(proc, options);

    const [stdout, stderr, exitCode] = await Promise.all([
      this.readStream(proc.stdout as ReadableStream<Uint8Array>, options),
      this.readStream(proc.stderr as ReadableStream<Uint8Array>, options),
      proc.exited,
    ]);
    cleanup();

    if (timedOut()) {
      throw new AlephaError(`Command timed out after ${options.timeout}ms`);
    }
    if (aborted()) {
      throw this.abortedError(this.killSignal(options));
    }

    return { stdout, stderr, exitCode };
  }

  /**
   * The whole text of a stream, handed to `onOutput` piece by piece as it
   * arrives.
   */
  protected async readStream(
    stream: ReadableStream<Uint8Array>,
    options: ShellRunOptions,
  ): Promise<string> {
    if (!options.onOutput) {
      return new Response(stream).text();
    }
    const decoder = new TextDecoder();
    let text = "";
    for await (const chunk of stream) {
      const piece = decoder.decode(chunk, { stream: true });
      text += piece;
      options.onOutput(piece);
    }
    return text + decoder.decode();
  }

  /**
   * Arms the timeout timer and abort listener over a spawned process.
   *
   * Returns flag readers (the promise settles AFTER the kill fires, so the
   * caller checks the flags once the process has exited) and a cleanup that
   * must run exactly once.
   */
  protected armKillSwitches(
    proc: { kill: (signal?: number | NodeJS.Signals) => void },
    options: ShellRunOptions,
  ): { timedOut: () => boolean; aborted: () => boolean; cleanup: () => void } {
    let timedOut = false;
    let aborted = false;

    const timer = options.timeout
      ? setTimeout(() => {
          timedOut = true;
          proc.kill("SIGTERM");
        }, options.timeout)
      : undefined;

    const abortSignal = this.killSignal(options);
    const onAbort = () => {
      aborted = true;
      proc.kill("SIGTERM");
    };
    if (abortSignal?.aborted) {
      onAbort();
    } else {
      abortSignal?.addEventListener("abort", onAbort, { once: true });
    }

    return {
      timedOut: () => timedOut,
      aborted: () => aborted,
      cleanup: () => {
        if (timer) clearTimeout(timer);
        abortSignal?.removeEventListener("abort", onAbort);
      },
    };
  }

  /**
   * Check if a command is installed and available in the system PATH.
   */
  public override async isInstalled(command: string): Promise<boolean> {
    return Bun.which(command) !== null;
  }
}
