import { $inject, Alepha, AlephaError } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";

import { GitRepoLock } from "./GitRepoLock.ts";
import { VendorLockReader } from "./VendorLockReader.ts";

/**
 * The history of the public repositories that projects vendor (#E277): one
 * clone per remote under `${DATA_DIR}/vendor`, commits and refs only, shared
 * by every project that vendors it.
 *
 * It is a cache. Nothing backs it up, it is made again when it is missing,
 * and one nobody used for {@link UNUSED_DAYS} days is deleted. It is not
 * under `git/`, which holds the projects' own repositories.
 *
 * ⚠️ What it contacts comes from a file anybody may push. It takes only what
 * `VendorLockReader` let through, on https, with no credential, no prompt and
 * no redirect, and stops at {@link TIMEOUT_MS} and {@link MAX_BYTES}.
 */
export class VendorRemote {
  public static readonly TIMEOUT_MS = 60_000;
  public static readonly MAX_BYTES = 100 * 1024 * 1024;
  /**
   * What one command may answer, kept in memory.
   */
  public static readonly MAX_OUTPUT = 32 * 1024 * 1024;
  /**
   * How often the size on disk is looked at during a fetch.
   */
  public static readonly WATCH_MS = 250;
  public static readonly UNUSED_DAYS = 30;
  /**
   * How long a remote is left alone after a fetch that failed.
   */
  public static readonly PAUSE_MINUTES = 10;
  /**
   * How recent a fetch is kept for a commit or a branch it did not bring: a
   * project synced to one published since pushes minutes later, and it
   * should not read as unknown until the night.
   */
  public static readonly MISSING_MINUTES = 1;
  /**
   * How many of them each clone remembers a fetch was made for in vain.
   */
  public static readonly ABSENT_KEPT = 200;
  protected static readonly META = "lore.json";

  /**
   * The limits of one fetch.
   */
  public timeoutMs = VendorRemote.TIMEOUT_MS;
  public maxBytes = VendorRemote.MAX_BYTES;

  protected readonly alepha = $inject(Alepha);
  protected readonly log = $logger();
  protected readonly dt = $inject(DateTimeProvider);
  protected readonly locks = $inject(GitRepoLock);
  /**
   * Until when each remote is left alone, in memory: another replica finds
   * out by itself.
   */
  protected readonly paused = new Map<string, string>();

  /**
   * Runs `read` on the clone of `remote`, fetched first when it is missing,
   * when its last fetch is before `olderThan`, or when it lacks `needs`.
   * Undefined when there is no clone to read: GitHub did not answer, or the
   * fetch went past a limit. A fetch that failed on a clone that is there
   * leaves it readable, with the date it had.
   *
   * One caller at a time per remote, across the replicas: the night checks
   * many projects that vendor the same one.
   */
  public async use<T>(
    remote: string,
    options: {
      olderThan?: string;
      needs: { commit: string; branch?: string };
    },
    read: (clone: VendorClone) => Promise<T>,
  ): Promise<T | undefined> {
    const dir = this.pathOf(remote);
    return await this.locks.withLock(
      `vendor:${this.keyOf(remote)}`,
      async () => {
        let fetchedAt = await this.fetchedAt(dir);
        let absent = (await this.meta(dir))?.absent ?? [];
        if (await this.isDue(dir, fetchedAt, absent, options)) {
          const before = fetchedAt;
          fetchedAt = await this.fetch(remote, dir, before);
          if (fetchedAt && fetchedAt !== before) {
            const missing = await this.missing(
              { dir, fetchedAt },
              options.needs,
            );
            absent = [...new Set([...missing, ...absent])].slice(
              0,
              VendorRemote.ABSENT_KEPT,
            );
          }
        }
        if (!fetchedAt) return undefined;
        await this.stamp(dir, fetchedAt, absent);
        try {
          return await read({ dir, fetchedAt });
        } catch (error) {
          // A clone a full disk or a crash damaged would fail for ever.
          await this.remove(dir);
          throw error;
        }
      },
      // Longer than the fetch somebody else may be in.
      { waitMs: this.timeoutMs * 2 },
    );
  }

  /**
   * Deletes the clones no check used for {@link UNUSED_DAYS} days, and what a
   * process that died left behind.
   */
  public async deleteUnused(): Promise<number> {
    const { readdir, stat } = await import("node:fs/promises");
    const before = this.dt.now().subtract(VendorRemote.UNUSED_DAYS, "days");
    let deleted = 0;
    for (const entry of await readdir(this.root()).catch(() => [])) {
      const dir = `${this.root()}/${entry}`;
      const usedAt =
        (await this.meta(dir))?.usedAt ??
        (await stat(dir).then(
          (it) => it.mtime.toISOString(),
          () => undefined,
        ));
      if (!usedAt || !this.dt.of(usedAt).isBefore(before)) continue;
      await this.remove(dir);
      deleted += 1;
    }
    return deleted;
  }

  // -------------------------------------------------------------------------
  // Reads of a clone
  // -------------------------------------------------------------------------

  public async hasCommit(clone: VendorClone, commit: string): Promise<boolean> {
    const { code } = await this.git(clone.dir, [
      "cat-file",
      "-e",
      `${commit}^{commit}`,
    ]);
    return code === 0;
  }

  /**
   * The last commit of a branch, and only of a branch: a tag of that name is
   * not followed.
   */
  public async branch(
    clone: VendorClone,
    name: string,
  ): Promise<string | undefined> {
    // The name is an option to git when it starts with a dash.
    if (name.startsWith("-")) return undefined;
    const valid = await this.git(clone.dir, [
      "check-ref-format",
      "--branch",
      name,
    ]);
    if (valid.code !== 0 || valid.out.trim() !== name) return undefined;
    const { code, out } = await this.git(clone.dir, [
      "rev-parse",
      "--verify",
      "--quiet",
      "--end-of-options",
      `refs/heads/${name}^{commit}`,
    ]);
    return code === 0 ? out.trim() : undefined;
  }

  /**
   * The stable releases, the `x.y.z` tags, highest first, each with its
   * commit and that commit's date. `in`: only those that commit contains.
   */
  public async releases(
    clone: VendorClone,
    options: { in?: string } = {},
  ): Promise<VendorRemoteRelease[]> {
    const out = await this.ask(clone.dir, [
      "for-each-ref",
      ...(options.in ? [`--merged=${options.in}`] : []),
      // An annotated tag has a commit of its own, behind the star.
      "--format=%(refname:strip=2) %(if)%(*objectname)%(then)%(*objectname) %(*committerdate:unix)%(else)%(objectname) %(committerdate:unix)%(end)",
      "refs/tags/[0-9]*.[0-9]*.[0-9]*",
    ]);
    const releases: VendorRemoteRelease[] = [];
    for (const line of out.split("\n")) {
      const [version = "", commit = "", seconds = ""] = line.split(" ");
      // No date: the tag of something that is not a commit.
      if (!VendorLockReader.isVersion(version) || !seconds) continue;
      releases.push({ version, commit, at: this.dateOf(seconds) });
    }
    return releases.sort((a, b) =>
      VendorRemote.compareVersions(b.version, a.version),
    );
  }

  public async contains(
    clone: VendorClone,
    commit: string,
    ancestor: string,
  ): Promise<boolean> {
    const { code, err, stopped } = await this.git(clone.dir, [
      "merge-base",
      "--is-ancestor",
      ancestor,
      commit,
    ]);
    if (stopped || code > 1) {
      throw new AlephaError(`git merge-base failed: ${stopped ?? err.trim()}`);
    }
    return code === 0;
  }

  /**
   * The commits `to` has and `from` does not: how many, the date of the
   * oldest, and the newest `limit`.
   */
  public async between(
    clone: VendorClone,
    from: string,
    to: string,
    limit: number,
  ): Promise<{
    total: number;
    since?: string;
    commits: Array<{ commit: string; at: string; subject: string }>;
  }> {
    const range = `${from}..${to}`;
    const dates = (await this.ask(clone.dir, ["log", "--format=%ct", range]))
      .split("\n")
      .filter(Boolean);
    if (dates.length === 0) return { total: 0, commits: [] };
    const listed = await this.ask(clone.dir, [
      "log",
      `--max-count=${limit}`,
      // Cut by git: a message may be megabytes long.
      "--format=%H %ct %<(200,trunc)%s",
      range,
    ]);
    return {
      total: dates.length,
      since: this.dateOf(
        dates.reduce((a, b) => (Number(b) < Number(a) ? b : a)),
      ),
      commits: listed
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          const [commit = "", seconds = ""] = line.split(" ", 2);
          return {
            commit,
            at: this.dateOf(seconds),
            subject: this.plain(
              line.slice(commit.length + seconds.length + 2),
            ).trim(),
          };
        }),
    };
  }

  public static compareVersions(a: string, b: string): number {
    const left = a.split(".").map(Number);
    const right = b.split(".").map(Number);
    for (let i = 0; i < 3; i++) {
      const diff = left[i]! - right[i]!;
      if (diff !== 0) return diff;
    }
    return 0;
  }

  // -------------------------------------------------------------------------
  // The clone
  // -------------------------------------------------------------------------

  public root(): string {
    const dataDir = String(this.alepha.env.DATA_DIR || "node_modules/.alepha");
    return `${dataDir.replace(/\/+$/, "")}/vendor`;
  }

  /**
   * GitHub reads an address without its case. `+` is in no owner nor name.
   */
  protected keyOf(remote: string): string {
    const [owner, name] = remote.split("/").slice(-2);
    return `${owner}+${name}`.toLowerCase();
  }

  protected pathOf(remote: string): string {
    return `${this.root()}/${this.keyOf(remote)}.git`;
  }

  /**
   * Where git goes for a remote. ⚠️ The one address this class contacts, and
   * the protocols git is allowed: a spec points them at a folder.
   */
  protected addressOf(remote: string): string {
    return remote;
  }

  protected readonly protocols: string = "https";

  protected async isDue(
    dir: string,
    fetchedAt: string | undefined,
    absent: string[],
    options: {
      olderThan?: string;
      needs: { commit: string; branch?: string };
    },
  ): Promise<boolean> {
    if (!fetchedAt) return true;
    const at = this.dt.of(fetchedAt);
    if (options.olderThan && at.isBefore(this.dt.of(options.olderThan))) {
      return true;
    }
    const recent = this.dt
      .now()
      .subtract(VendorRemote.MISSING_MINUTES, "minutes");
    if (!at.isBefore(recent)) return false;
    // Once each: a branch that is not there would fetch on every push.
    return (await this.missing({ dir, fetchedAt }, options.needs)).some(
      (it) => !absent.includes(it),
    );
  }

  /**
   * What a clone lacks of what a project names.
   */
  protected async missing(
    clone: VendorClone,
    needs: { commit: string; branch?: string },
  ): Promise<string[]> {
    const { commit, branch } = needs;
    const missing: string[] = [];
    if (!(await this.hasCommit(clone, commit))) missing.push(commit);
    if (branch !== undefined && !(await this.branch(clone, branch))) {
      missing.push(`refs/heads/${branch}`);
    }
    return missing;
  }

  /**
   * Fetches every branch and tag, and answers when the clone was last
   * fetched: now, or what it was when the fetch failed, or nothing when no
   * clone is left.
   */
  protected async fetch(
    remote: string,
    dir: string,
    fetchedAt: string | undefined,
  ): Promise<string | undefined> {
    const key = this.keyOf(remote);
    const until = this.paused.get(key);
    if (until && this.dt.now().isBefore(this.dt.of(until))) return fetchedAt;
    this.paused.delete(key);

    const { mkdir, rename } = await import("node:fs/promises");
    // A first clone shows under its name once it is whole.
    const target = fetchedAt
      ? dir
      : `${this.root()}/new-${crypto.randomUUID()}`;
    let stopped: string | undefined;
    try {
      if (!fetchedAt) {
        await this.remove(dir);
        await mkdir(target, { recursive: true });
        await this.ask(target, ["init", "--bare", "--quiet", "."]);
        await this.ask(target, [
          "config",
          "remote.origin.url",
          this.addressOf(remote),
        ]);
      } else {
        await this.unlock(target);
      }
      const fetched = await this.git(
        target,
        [
          "fetch",
          "--quiet",
          "--prune",
          "--no-tags",
          "--no-write-fetch-head",
          "--no-auto-maintenance",
          "--no-recurse-submodules",
          "--filter=tree:0",
          "origin",
          "+refs/heads/*:refs/heads/*",
          "+refs/tags/*:refs/tags/*",
        ],
        { fetch: true },
      );
      stopped = fetched.stopped;
      if (stopped) throw new AlephaError(`The source ${stopped}`);
      if (fetched.code !== 0) {
        throw new AlephaError(fetched.err.trim().slice(0, 500));
      }
      const now = this.dt.nowISOString();
      await this.stamp(target, now);
      if (!fetchedAt) await rename(target, dir);
      return now;
    } catch (error) {
      // Killed halfway, or too big: nothing of it is worth keeping.
      if (!fetchedAt || stopped) await this.remove(target);
      this.paused.set(
        key,
        this.dt.now().add(VendorRemote.PAUSE_MINUTES, "minutes").toISOString(),
      );
      this.log.warn("A vendored source could not be fetched", {
        remote,
        error: error instanceof Error ? error.message : String(error),
      });
      return stopped ? undefined : fetchedAt;
    }
  }

  /**
   * Deletes the lock files of a git killed halfway: every later fetch would
   * fail on them. Nobody else writes here while the lease is held, and git
   * refuses a branch or a tag whose name ends with `.lock`.
   */
  protected async unlock(dir: string): Promise<void> {
    const { readdir, rm } = await import("node:fs/promises");
    for (const entry of await readdir(dir, {
      withFileTypes: true,
      recursive: true,
    })) {
      if (!entry.isFile() || !entry.name.endsWith(".lock")) continue;
      await rm(`${entry.parentPath}/${entry.name}`, { force: true });
    }
  }

  protected async fetchedAt(dir: string): Promise<string | undefined> {
    return (await this.meta(dir))?.fetchedAt;
  }

  protected async meta(
    dir: string,
  ): Promise<
    { fetchedAt: string; usedAt: string; absent?: string[] } | undefined
  > {
    const { readFile } = await import("node:fs/promises");
    try {
      const meta = JSON.parse(
        await readFile(`${dir}/${VendorRemote.META}`, "utf8"),
      );
      return meta?.fetchedAt && meta.usedAt ? meta : undefined;
    } catch {
      return undefined;
    }
  }

  protected async stamp(
    dir: string,
    fetchedAt: string,
    absent: string[] = [],
  ): Promise<void> {
    const { rename, writeFile } = await import("node:fs/promises");
    const file = `${dir}/${VendorRemote.META}`;
    await writeFile(
      `${file}.new`,
      JSON.stringify({ fetchedAt, usedAt: this.dt.nowISOString(), absent }),
    );
    await rename(`${file}.new`, file);
  }

  protected async remove(dir: string): Promise<void> {
    const { rm } = await import("node:fs/promises");
    await rm(dir, { recursive: true, force: true });
  }

  protected async sizeOf(dir: string): Promise<number> {
    const { readdir, stat } = await import("node:fs/promises");
    const entries = await readdir(dir, {
      withFileTypes: true,
      recursive: true,
    }).catch(() => []);
    let total = 0;
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      total += await stat(`${entry.parentPath}/${entry.name}`).then(
        (it) => it.size,
        () => 0,
      );
    }
    return total;
  }

  /**
   * Whoever writes a commit chooses its date: one past the year 9999 is no
   * date a schema takes, nor a JavaScript date in the end.
   */
  protected dateOf(seconds: string): string {
    return this.dt
      .of(Math.min(Number(seconds) || 0, 253_402_300_799) * 1000)
      .toISOString();
  }

  /**
   * A text a database keeps and a page shows on one line.
   */
  protected plain(text: string): string {
    return text.replace(/[\u0000-\u001f\u007f]/g, " ").toWellFormed();
  }

  /**
   * {@link git}, throwing when it fails.
   */
  protected async ask(dir: string, args: string[]): Promise<string> {
    const { code, out, err, stopped } = await this.git(dir, args);
    if (stopped) throw new AlephaError(`git ${args[0]} ${stopped}`);
    if (code !== 0) {
      throw new AlephaError(
        `git ${args[0]} failed (${code}): ${err.trim().slice(0, 500)}`,
      );
    }
    return out;
  }

  /**
   * One git command in a clone, with nothing of this machine's configuration
   * nor of the process's environment. `stopped`: it was killed for what it
   * took, in time or in size.
   *
   * ⚠️ `GIT_NO_LAZY_FETCH` on every read: in a partial clone, a commit that is
   * not there, and the file names it, makes git fetch again.
   */
  protected async git(
    dir: string,
    args: string[],
    options: { fetch?: boolean } = {},
  ): Promise<{ code: number; out: string; err: string; stopped?: string }> {
    const { spawn } = await import("node:child_process");
    const config = {
      "core.hooksPath": "/dev/null",
      "core.fsync": "none",
      "credential.helper": "",
      "fetch.unpackLimit": "1",
      "gc.auto": "0",
      "http.followRedirects": "false",
      "log.showSignature": "false",
    };
    return await new Promise((resolve, reject) => {
      const child = spawn(
        "git",
        [
          ...Object.entries(config).flatMap(([key, value]) => [
            "-c",
            `${key}=${value}`,
          ]),
          `--git-dir=.`,
          ...args,
        ],
        {
          cwd: dir,
          // Its own group: a fetch is several processes.
          detached: true,
          stdio: ["ignore", "pipe", "pipe"],
          env: {
            PATH: process.env.PATH,
            HOME: "/nonexistent",
            LC_ALL: "C.UTF-8",
            GIT_CONFIG_NOSYSTEM: "1",
            GIT_CONFIG_GLOBAL: "/dev/null",
            GIT_TERMINAL_PROMPT: "0",
            GIT_ALLOW_PROTOCOL: options.fetch ? this.protocols : "none",
            ...(options.fetch ? {} : { GIT_NO_LAZY_FETCH: "1" }),
          },
        },
      );
      let stopped: string | undefined;
      const stop = (reason: string) => {
        if (stopped) return;
        stopped = reason;
        try {
          process.kill(-child.pid!, "SIGKILL");
        } catch {
          child.kill("SIGKILL");
        }
      };
      const timer = setTimeout(
        () => stop(`took more than ${this.timeoutMs} ms`),
        this.timeoutMs,
      );
      const weigh = async () => {
        if ((await this.sizeOf(dir)) > this.maxBytes) {
          stop(`is more than ${this.maxBytes} bytes`);
        }
      };
      let weighing = false;
      const watch = options.fetch
        ? setInterval(() => {
            if (weighing) return;
            weighing = true;
            void weigh().finally(() => {
              weighing = false;
            });
          }, VendorRemote.WATCH_MS)
        : undefined;
      const chunks: { out: Uint8Array[]; err: Uint8Array[] } = {
        out: [],
        err: [],
      };
      let size = 0;
      const keep = (list: Uint8Array[]) => (chunk: Uint8Array) => {
        size += chunk.length;
        if (size > VendorRemote.MAX_OUTPUT) stop("answered too much");
        else list.push(chunk);
      };
      child.stdout.on("data", keep(chunks.out));
      child.stderr.on("data", keep(chunks.err));
      const clear = () => {
        clearTimeout(timer);
        clearInterval(watch);
      };
      child.on("error", (error) => {
        clear();
        reject(
          new AlephaError(
            `Cannot run git (${error.message}). Lore needs the git binary on its PATH.`,
          ),
        );
      });
      child.on("close", async (code) => {
        clear();
        // Small enough to be over before it was weighed.
        if (options.fetch && !stopped) await weigh();
        const text = (list: Uint8Array[]) => Buffer.concat(list).toString();
        resolve({
          code: code ?? 1,
          out: text(chunks.out),
          err: text(chunks.err),
          stopped,
        });
      });
    });
  }
}

/**
 * A clone somebody holds the turn on: read it inside `VendorRemote.use` only.
 */
export interface VendorClone {
  dir: string;
  fetchedAt: string;
}

export interface VendorRemoteRelease {
  version: string;
  commit: string;
  /**
   * The commit's date.
   */
  at: string;
}
