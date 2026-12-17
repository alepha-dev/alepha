import { AlephaError } from "alepha";
export interface ComposeRunOptions {
  vars?: Record<string, string>;
  stdin?: string;
  timeoutMs?: number;
}

export interface ComposeExecIo {
  stdin?: string;
  stdout?: string;
  env?: Record<string, string>;
}

/**
 * Injectable runner for `docker compose` and `docker exec` invocations.
 *
 * Preserves minimal-environment secret isolation (passing only PATH, HOME,
 * DOCKER_HOST, and the explicit stack variables — never Bay's own environment).
 */
export class ComposeRunner {
  /** The `docker` binary Compose runs through; a spec can substitute it. */
  public bin = "docker";

  /** What Compose runs with: enough to find the daemon, none of Bay's own variables. */
  protected minimalEnv(
    vars: Record<string, string> = {},
  ): Record<string, string> {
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
      throw new AlephaError(
        `docker compose ${args.join(" ")} failed:\n${tail}`,
      );
    }
    return out;
  }

  /** Run `docker exec` in a service's container, with optional file stdin/stdout. */
  public async exec(
    container: string,
    argv: string[],
    io: ComposeExecIo = {},
  ): Promise<void> {
    const envFlags = Object.entries(io.env ?? {}).flatMap(([k, v]) => [
      "-e",
      `${k}=${v}`,
    ]);
    const proc = Bun.spawn(
      [
        this.bin,
        "exec",
        ...(io.stdin ? ["-i"] : []),
        ...envFlags,
        container,
        ...argv,
      ],
      {
        stdin: io.stdin ? Bun.file(io.stdin) : "ignore",
        stdout: io.stdout ? Bun.file(io.stdout) : "ignore",
        stderr: "pipe",
      },
    );
    const err = await new Response(proc.stderr).text();
    if ((await proc.exited) !== 0) {
      throw new AlephaError(
        `${argv.join(" ")} in ${container} failed: ${err.trim().split("\n").slice(-5).join("\n")}`,
      );
    }
  }
}
