import { AlephaError } from "alepha";

import type {
  ShellCommandResult,
  ShellProvider,
  ShellRunOptions,
} from "./ShellProvider.ts";

// ---------------------------------------------------------------------------------------------------------------------

export interface MemoryShellCall {
  /**
   * The command as a display string. Argv-array calls are recorded as their
   * space-joined form so `wasCalled` assertions work for both call styles.
   */
  command: string;

  /**
   * The original argv array, when the call used the array form.
   */
  argv?: string[];

  options: ShellRunOptions;
}

export interface MemoryShellProviderOptions {
  /**
   * Simulated outputs for specific commands.
   * Key is the command string, value is the stdout to return.
   */
  outputs?: Record<string, string>;

  /**
   * Commands that should throw an error.
   * Key is the command string, value is the error message.
   */
  errors?: Record<string, string>;

  /**
   * Commands that are considered "installed" in the system PATH.
   */
  installedCommands?: string[];
}

// ---------------------------------------------------------------------------------------------------------------------

/**
 * In-memory implementation of ShellProvider for testing.
 *
 * Records all commands that would be executed without actually running them.
 * Can be configured to return specific outputs or throw errors for testing.
 *
 * @example
 * ```typescript
 * // In tests, substitute the real ShellProvider with MemoryShellProvider
 * const alepha = Alepha.create().with({
 *   provide: ShellProvider,
 *   use: MemoryShellProvider,
 * });
 *
 * // Configure mock behavior
 * const shell = alepha.inject(MemoryShellProvider);
 * shell.configure({
 *   outputs: { "echo hello": "hello\n" },
 *   errors: { "failing-cmd": "Command failed" },
 * });
 *
 * // Or use the fluent API
 * shell.outputs.set("another-cmd", "output");
 * shell.errors.set("another-error", "Error message");
 *
 * // Run code that uses ShellProvider
 * const service = alepha.inject(MyService);
 * await service.doSomething();
 *
 * // Verify commands were called
 * expect(shell.calls).toHaveLength(2);
 * expect(shell.calls[0].command).toBe("yarn install");
 * ```
 */
export class MemoryShellProvider implements ShellProvider {
  /**
   * All recorded shell calls.
   */
  public calls: MemoryShellCall[] = [];

  /**
   * Simulated outputs for specific commands.
   */
  public outputs = new Map<string, string>();

  /**
   * Commands that should throw an error.
   */
  public errors = new Map<string, string>();

  /**
   * Commands considered installed in the system PATH.
   */
  public installedCommands = new Set<string>();

  /**
   * Configure the mock with predefined outputs, errors, and installed commands.
   */
  public configure(options: MemoryShellProviderOptions): this {
    if (options.outputs) {
      for (const [cmd, output] of Object.entries(options.outputs)) {
        this.outputs.set(cmd, output);
      }
    }
    if (options.errors) {
      for (const [cmd, error] of Object.entries(options.errors)) {
        this.errors.set(cmd, error);
      }
    }
    if (options.installedCommands) {
      for (const cmd of options.installedCommands) {
        this.installedCommands.add(cmd);
      }
    }
    return this;
  }

  /**
   * The refusals `NodeShellProvider` makes before running anything, so a
   * spec on this provider cannot pass on a call production refuses. Thrown
   * before the call is recorded.
   */
  protected assertRunnable(
    command: string | string[],
    options: ShellRunOptions,
  ): void {
    if (Array.isArray(command)) {
      if (command.length === 0) {
        throw new AlephaError("Cannot run an empty argv array");
      }
      return;
    }
    if (options.stdin !== undefined) {
      throw new AlephaError(
        'stdin requires the argv-array form: run(["cmd", "arg"], { stdin }).',
      );
    }
    if (command.trim() === "") {
      throw new AlephaError("Cannot run an empty command");
    }
  }

  /**
   * Record command and return simulated output.
   */
  public async run(
    command: string | string[],
    options: ShellRunOptions = {},
  ): Promise<string> {
    this.assertRunnable(command, options);
    const key = Array.isArray(command) ? command.join(" ") : command;
    this.calls.push({
      command: key,
      argv: Array.isArray(command) ? command : undefined,
      options,
    });

    // Check for configured error
    const errorMsg = this.errors.get(key);
    if (errorMsg) {
      throw new AlephaError(errorMsg);
    }

    // Return configured output or empty string
    const output = this.outputs.get(key) ?? "";
    if (output && options.capture) {
      options.onOutput?.(output);
    }
    return output;
  }

  /**
   * Record command and return a simulated structured result.
   *
   * A configured error becomes `{ exitCode: 1, stderr }`: the structured
   * API resolves on failure instead of throwing, matching the real
   * providers' contract.
   */
  public async capture(
    command: string | string[],
    options: ShellRunOptions = {},
  ): Promise<ShellCommandResult> {
    this.assertRunnable(command, options);
    const key = Array.isArray(command) ? command.join(" ") : command;
    this.calls.push({
      command: key,
      argv: Array.isArray(command) ? command : undefined,
      options,
    });

    const errorMsg = this.errors.get(key);
    if (errorMsg) {
      options.onOutput?.(errorMsg);
      return { stdout: "", stderr: errorMsg, exitCode: 1 };
    }

    const stdout = this.outputs.get(key) ?? "";
    if (stdout) {
      options.onOutput?.(stdout);
    }
    return { stdout, stderr: "", exitCode: 0 };
  }

  /**
   * Check if a specific command was called.
   */
  public wasCalled(command: string): boolean {
    return this.calls.some((call) => call.command === command);
  }

  /**
   * Check if a command matching a pattern was called.
   */
  public wasCalledMatching(pattern: RegExp): boolean {
    return this.calls.some((call) => pattern.test(call.command));
  }

  /**
   * Get all calls matching a pattern.
   */
  public getCallsMatching(pattern: RegExp): MemoryShellCall[] {
    return this.calls.filter((call) => pattern.test(call.command));
  }

  /**
   * Check if a command is installed.
   */
  public async isInstalled(command: string): Promise<boolean> {
    return this.installedCommands.has(command);
  }

  /**
   * Reset all recorded state.
   */
  public reset(): void {
    this.calls = [];
    this.outputs.clear();
    this.errors.clear();
    this.installedCommands.clear();
  }
}
