/**
 * The host commands the ingress runs: `nft` and `ufw`. A class so a spec
 * substitutes it; Bay runs them as root, as the service does.
 */
export class HostCommands {
  /** Whether `name` is on PATH. */
  public installed(name: string): boolean {
    return Bun.which(name) !== null;
  }

  /** Run `cmd` with `stdin`; the exit code and what it printed, both streams. */
  public async run(
    cmd: string[],
    stdin?: string,
  ): Promise<{ code: number; output: string }> {
    const proc = Bun.spawn(cmd, {
      stdin: stdin === undefined ? "ignore" : new TextEncoder().encode(stdin),
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    const code = await proc.exited;
    return { code, output: `${out}${err}`.trim() };
  }
}
