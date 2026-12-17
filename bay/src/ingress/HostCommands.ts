import { $inject } from "alepha";
import { ShellProvider } from "alepha/system";

/**
 * The host commands the ingress runs: `nft` and `ufw`. A class so a spec
 * substitutes it; Bay runs them as root, as the service does.
 */
export class HostCommands {
  protected readonly shell = $inject(ShellProvider);

  /** Whether `name` is on PATH. */
  public installed(name: string): boolean {
    return Bun.which(name) !== null;
  }

  /** Run `cmd` with `stdin`; the exit code and what it printed, both streams. */
  public async run(
    cmd: string[],
    stdin?: string,
  ): Promise<{ code: number; output: string }> {
    const result = await this.shell.capture(cmd, { stdin });
    return {
      code: result.exitCode,
      output: `${result.stdout}${result.stderr}`.trim(),
    };
  }
}
