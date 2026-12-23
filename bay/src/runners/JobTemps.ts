import { createHash } from "node:crypto";
import { basename, join } from "node:path";

import { $inject } from "alepha";
import { $logger } from "alepha/logger";

import { GitCli } from "./GitCli.ts";
import { type JobsUser, type JobTemp, ProcessRunner } from "./ProcessRunner.ts";

/**
 * A temp folder of its own for each job (#Q6209), under the jobs base, so on
 * the disk its workspaces are on: `TMPDIR`, `TMP` and `TEMP` name it, and it
 * goes when the job ends. `/tmp` is a tmpfs on many hosts, where a file is
 * memory of Bay's own service, kept after the job that wrote it: finished jobs
 * once left enough there to stall the daemon.
 *
 * A Bay running as root also puts the folder over the job's `/tmp`, in a mount
 * namespace of the job's own, for what is written to a literal `/tmp/...`. A
 * Bay running as a user may mount nothing: there, only the variables say where
 * to write.
 */
export class JobTemps {
  public static readonly DIR = ".tmp";
  public static readonly REMOVE_TIMEOUT_MS = 10 * 60_000;

  protected readonly log = $logger();
  protected readonly runner = $inject(ProcessRunner);

  /** The folders of the jobs that run, or being removed: never swept. */
  protected readonly live = new Set<string>();
  protected readonly removals = new Set<Promise<void>>();
  /** This Bay's own folders start with it: another Bay may share the base. */
  protected prefix = "";
  protected saidShared = false;

  /** Called once Bay's data directory is known, before any job. */
  public setup(dataDir: string): void {
    this.prefix = `${JobTemps.hash(dataDir, 6)}-`;
  }

  /**
   * Make a job's temp folder. Its name is short: a Unix socket's path holds
   * about 100 characters, and tools put theirs in `TMPDIR`.
   */
  public async create(user: JobsUser, id: string): Promise<JobTemp> {
    const root = this.root(user);
    const name = `${this.prefix}${JobTemps.hash(id, 12)}`;
    const dir = join(root, name);
    this.live.add(name);
    try {
      await this.runner.asJobsUser(
        user,
        "mkdir",
        "-p",
        "-m",
        "700",
        "--",
        root,
        dir,
      );
    } catch (error) {
      this.live.delete(name);
      throw error;
    }
    const temp: JobTemp = { dir };
    const refusal = await this.runner.privateTmpRefusal(user, dir);
    if (refusal === undefined) temp.overTmp = true;
    else if (this.runner.switchUser && !this.saidShared) {
      this.saidShared = true;
      this.log.warn(
        `Jobs share the host's /tmp, and what they write there stays: ${refusal}`,
      );
    }
    return temp;
  }

  /**
   * Remove an ended job's folder. Never throws: one that stays is taken by
   * the next {@link sweep}.
   */
  public remove(user: JobsUser, temp: JobTemp): Promise<void> {
    const name = basename(temp.dir);
    const removal = this.delete(user, temp.dir).finally(() => {
      this.live.delete(name);
      this.removals.delete(removal);
    });
    this.removals.add(removal);
    return removal;
  }

  /**
   * Remove the folders this Bay left and no job of it uses: at start, those of
   * the jobs that did not survive the last stop.
   */
  public async sweep(user: JobsUser): Promise<number> {
    const root = this.root(user);
    let removed = 0;
    for (const name of GitCli.listDir(root)) {
      if (!this.owns(name) || this.live.has(name)) continue;
      this.live.add(name);
      const dir = join(root, name);
      await this.remove(user, { dir });
      if (!GitCli.pathExists(dir)) removed++;
    }
    return removed;
  }

  /** Resolves once the removals under way are over. */
  public async settled(): Promise<void> {
    await Promise.all(this.removals);
  }

  protected root(user: JobsUser): string {
    return join(this.runner.base(user), JobTemps.DIR);
  }

  protected owns(name: string): boolean {
    return (
      this.prefix !== "" &&
      name.startsWith(this.prefix) &&
      /^[0-9a-f]{12}$/.test(name.slice(this.prefix.length))
    );
  }

  protected async delete(user: JobsUser, dir: string): Promise<void> {
    try {
      // Some tools leave read-only folders (Go's module cache), which `rm`
      // does not empty.
      const out = await this.runner.run(
        user,
        "/bin/sh",
        [
          "-c",
          'chmod -R u+rwX -- "$1" 2>/dev/null; exec rm -rf -- "$1"',
          "sh",
          dir,
        ],
        {
          cwd: user.home,
          env: this.runner.env(user),
          timeoutMs: JobTemps.REMOVE_TIMEOUT_MS,
        },
      );
      if (out.code !== 0) {
        this.log.warn("A job's temp folder could not be removed yet", {
          dir,
          error: ProcessRunner.cut(out.stderr.trim(), 300),
        });
      }
    } catch (error) {
      this.log.warn("A job's temp folder could not be removed yet", {
        dir,
        error: (error as Error).message,
      });
    }
  }

  protected static hash(text: string, length: number): string {
    return createHash("sha256").update(text).digest("hex").slice(0, length);
  }
}
