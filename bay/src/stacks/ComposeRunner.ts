export interface ComposeRunOptions {
  vars?: Record<string, string>;
  stdin?: string;
  timeoutMs?: number;
}

/**
 * Injectable runner for `docker compose` (and streaming `docker exec` calls in
 * stack backups), keeping child environments minimal so Bay's own variables
 * never leak into compose interpolation or containers.
 */
export class ComposeRunner {
  /** The `docker` binary Compose runs through; a spec points it elsewhere. */
  public bin = "docker";

  /** What Compose runs with: enough to find the daemon, none of Bay's own variables. */
  public minimalEnv(vars: Record<string, string> = {}): Record<string, string> {
    const env: Record<string, string> = {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      HOME: process.env.HOME ?? "/",
    };
    if (process.env.DOCKER_HOST) env.DOCKER_HOST = process.env.DOCKER_HOST;
    return { ...env, ...vars };
  }

  /** Run `docker compose`: its stdout, or the last lines of what it printed. */
  public async run(
    dir: string,
    project: string,
    args: string[],
    options: ComposeRunOptions = {},
  ): Promise<string> {
    const proc = Bun.spawn(
      [
        this.bin,
        "compose",
        "--project-name",
        project,
        "--project-directory",
        dir,
        ...args,
      ],
      {
        cwd: dir,
        env: this.minimalEnv(options.vars),
        stdin:
          options.stdin === undefined
            ? "ignore"
            : new TextEncoder().encode(options.stdin),
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const timer = setTimeout(
      () => proc.kill(),
      options.timeoutMs ?? 5 * 60_000,
    );
    const [out, err] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    const code = await proc.exited;
    clearTimeout(timer);
    if (code !== 0) {
      const tail = `${out}\n${err}`.trim().split("\n").slice(-20).join("\n");
      throw new Error(`docker compose ${args.join(" ")} failed:\n${tail}`);
    }
    return out;
  }

  /** Spawn `docker ...` directly (used by stack backups for streaming stdout/stdin). */
  public spawn(
    args: string[],
    options: Parameters<typeof Bun.spawn>[1],
  ): ReturnType<typeof Bun.spawn> {
    return Bun.spawn([this.bin, ...args], options);
  }
}
