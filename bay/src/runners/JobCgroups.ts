import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  writeFileSync,
} from "node:fs";
import { totalmem } from "node:os";
import { basename, dirname, join } from "node:path";

import { AlephaError, $env, $inject, z } from "alepha";
import { $logger } from "alepha/logger";

import { ConfigStore } from "../config/ConfigStore.ts";

/** One job's cgroup: where its processes are, and what it may use. */
export interface JobCgroup {
  dir: string;
  /** Its `memory.max`, in bytes. */
  limit: number;
  /** Whether the kernel OOM-killed anything in it. */
  oomKilled(): boolean;
  /**
   * Look at the job's memory now (#Q5271): when it is the most the job has
   * used yet, remember its largest process. An OOM kill takes the whole
   * cgroup at once, so this is how its reason can still name the process
   * that held the most; the runner calls it every few seconds.
   */
  sample(): void;
  /** The largest process at the job's most-memory sample, if one was seen. */
  largest(): JobProcess | undefined;
  /** The most memory the job used (`memory.peak`), in bytes, when the kernel says. */
  peak(): number | undefined;
  /** Kill what is left in it and remove it. */
  remove(): Promise<void>;
}

/** A process of a job, as {@link JobCgroup.largest} names it. */
export interface JobProcess {
  pid: number;
  /** Its command line, cut to 120 characters. */
  command: string;
  /** Its resident memory, in bytes. */
  rss: number;
  /** The whole job's memory at that moment, in bytes. */
  total: number;
}

/**
 * A cgroup of its own for each agent job, with a memory cap (#Q5210), so a
 * job whose memory runs away is OOM-killed alone instead of taking Bay, its
 * other jobs and its apps with it.
 *
 * Linux with cgroup v2 only, under a delegated cgroup: the unit `bay install`
 * writes carries `Delegate=yes`. At start Bay moves itself (and anything else
 * in its cgroup) into `<cgroup>/daemon`, since cgroup v2 lets a cgroup hand
 * controllers to its children only once no process sits in it, enables the
 * memory controller below, and creates each job's cgroup as
 * `<cgroup>/jobs/<id>`. A job joins its cgroup before it execs anything
 * ({@link wrap}), so nothing it starts escapes the cap.
 *
 * Anything else (macOS, cgroup v1, a cgroup Bay may not write, `off`) runs
 * jobs as before, uncapped, and {@link status} says why.
 */
export class JobCgroups {
  protected readonly log = $logger();
  protected readonly config = $inject(ConfigStore);
  protected readonly env = $env(
    z.object({
      INVOCATION_ID: z.text().optional(),
    }),
  );

  /** Seams for the tests: the cgroup v2 mount, this process's cgroup file, the host's memory. */
  public mount = "/sys/fs/cgroup";
  public proc = "/proc";
  public selfCgroupFile = "/proc/self/cgroup";
  public platform: string = process.platform;
  public totalMemory: () => number = totalmem;
  /** A cgroup goes with rmdir, its files with it; a spec's plain folder does not. */
  public rmdir: (dir: string) => void = rmdirSync;
  /**
   * Whether systemd started this process as a service: it sets
   * `INVOCATION_ID` for a unit's processes, and a job's closed environment
   * never carries it, so a Bay a job starts (a spec's) never touches the
   * cgroup of the Bay running that job.
   */
  public underSystemd: () => boolean = () => !!this.env.INVOCATION_ID;
  /**
   * Whether systemd delegates `unit`'s cgroup to it, as its `Delegate`
   * property says: the memory controller shows in a unit's cgroup with
   * systemd's own accounting, delegated or not.
   */
  public delegated: (unit: string, user: boolean) => boolean = (unit, user) =>
    spawnSync(
      "systemctl",
      [...(user ? ["--user"] : []), "show", "-p", "Delegate", "--value", unit],
      { encoding: "utf8", timeout: 5_000 },
    )
      .stdout?.trim()
      .toLowerCase() === "yes";

  protected root?: string;
  protected why = "not set up yet";

  /** The cgroup jobs are created under, when Bay could set it up. */
  public get jobsDir(): string | undefined {
    return this.root ? join(this.root, "jobs") : undefined;
  }

  /**
   * Find Bay's cgroup and prepare it for jobs. Never throws: a host where
   * it cannot is one where jobs run uncapped, and {@link status} says why.
   */
  public setup(warn = true): void {
    this.root = undefined;
    try {
      this.root = this.prepare();
      this.why = "";
      this.removeStale();
    } catch (error) {
      this.why = (error as Error).message;
      if (warn) this.log.warn(`Jobs run without a memory cap: ${this.why}`);
    }
  }

  protected prepare(): string {
    if (this.platform !== "linux") {
      throw new AlephaError("job memory caps need Linux cgroups");
    }
    if (!this.underSystemd()) {
      throw new AlephaError(
        "Bay was not started by its systemd unit, which gives it its cgroup",
      );
    }
    let own: string | undefined;
    try {
      own = readFileSync(this.selfCgroupFile, "utf8")
        .split("\n")
        .find((line) => line.startsWith("0::"))
        ?.slice(3)
        .trim();
    } catch {
      // no /proc
    }
    if (!own) throw new AlephaError("this host has no cgroup v2 hierarchy");
    let root = join(this.mount, own);
    // A Bay that set this up already (or the one it replaced) sits in the
    // leaf; the delegated cgroup is its parent.
    if (basename(root) === "daemon") root = dirname(root);
    // Only a service's own cgroup: Bay never moves processes it does not
    // own, as it would in a container's root or a login session.
    if (!basename(root).endsWith(".service")) {
      throw new AlephaError(
        `Bay does not run in a service's own cgroup (${root.slice(this.mount.length) || "/"}): start it with its service unit`,
      );
    }
    const unit = basename(root);
    if (!this.delegated(unit, own.includes("/user@"))) {
      throw new AlephaError(
        `${unit} does not delegate its cgroup to Bay yet: its unit needs Delegate=yes, which Bay adds at start and which holds from the service's next restart (systemctl restart bay)`,
      );
    }
    const controllers = this.read(join(root, "cgroup.controllers"));
    if (!controllers.split(/\s+/).includes("memory")) {
      throw new AlephaError(
        `the memory controller is not available in Bay's cgroup ${root}: its service unit needs Delegate=yes (bay install writes it)`,
      );
    }
    try {
      const leaf = join(root, "daemon");
      mkdirSync(leaf, { recursive: true });
      for (const pid of this.pids(root)) {
        writeFileSync(join(leaf, "cgroup.procs"), pid);
      }
      this.enable(root);
      const jobs = join(root, "jobs");
      mkdirSync(jobs, { recursive: true });
      this.enable(jobs);
    } catch (error) {
      throw new AlephaError(
        `Bay's cgroup ${root} is not delegated to it (${(error as Error).message}): its service unit needs Delegate=yes`,
      );
    }
    return root;
  }

  protected enable(dir: string): void {
    const enabled = this.read(join(dir, "cgroup.subtree_control"));
    if (!enabled.split(/\s+/).includes("memory")) {
      writeFileSync(join(dir, "cgroup.subtree_control"), "+memory");
    }
  }

  /** Job cgroups a previous Bay left: what is in them is killed, they go. */
  protected removeStale(): void {
    const jobs = this.jobsDir;
    if (!jobs) return;
    for (const name of readdirSync(jobs, { withFileTypes: true })) {
      if (name.isDirectory())
        void this.handle(join(jobs, name.name), 0).remove();
    }
  }

  /**
   * The memory cap `runners:memoryMax` sets, in bytes, or undefined when it
   * is `off`.
   */
  public memoryMax(): number | undefined {
    return JobCgroups.parseMemoryMax(
      this.config.current.runners.memoryMax,
      this.totalMemory(),
    );
  }

  /** Whether jobs are capped, at what, or why not. */
  public status(): { memoryMax?: number; off?: string } {
    const max = this.memoryMax();
    if (max === undefined) return { off: "runners:memoryMax is off" };
    if (!this.root) return { off: this.why };
    return { memoryMax: max };
  }

  /**
   * Create a job's cgroup with its cap, or undefined when jobs run
   * uncapped. A failure here runs the job uncapped, logged.
   */
  public create(id: string): JobCgroup | undefined {
    const jobs = this.jobsDir;
    const limit = this.memoryMax();
    if (!jobs || limit === undefined) return undefined;
    const dir = join(jobs, id);
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "memory.max"), String(limit));
    } catch (error) {
      this.log.warn("A job's cgroup could not be created: it runs uncapped", {
        id,
        error,
      });
      return undefined;
    }
    // Optional knobs: the whole job dies on an OOM rather than one process
    // of it, and swap does not stand in for the cap.
    for (const [file, value] of [
      ["memory.oom.group", "1"],
      ["memory.swap.max", "0"],
    ] as const) {
      try {
        if (existsSync(join(dir, file))) writeFileSync(join(dir, file), value);
      } catch {
        // an older kernel
      }
    }
    return this.handle(dir, limit);
  }

  protected handle(dir: string, limit: number): JobCgroup {
    let most = 0;
    let largest: JobProcess | undefined;
    return {
      dir,
      limit,
      sample: () => {
        const total = Number(this.read(join(dir, "memory.current")).trim());
        if (!Number.isFinite(total) || total <= most) return;
        most = total;
        const top = this.largestProcess(dir);
        if (top) largest = { ...top, total };
      },
      largest: () => largest,
      peak: () => {
        const peak = Number(this.read(join(dir, "memory.peak")).trim());
        return peak > 0 ? peak : undefined;
      },
      oomKilled: () => {
        const events = this.read(join(dir, "memory.events"));
        return /^oom(?:_group)?_kill [1-9]/m.test(events);
      },
      remove: async () => {
        try {
          if (existsSync(join(dir, "cgroup.kill"))) {
            writeFileSync(join(dir, "cgroup.kill"), "1");
          }
        } catch {
          // gone already
        }
        for (let attempt = 0; attempt < 20; attempt++) {
          try {
            this.rmdir(dir);
            return;
          } catch (error) {
            const code = (error as NodeJS.ErrnoException).code;
            if (code === "ENOENT") return;
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
        }
        this.log.warn("A job's cgroup could not be removed", { dir });
      },
    };
  }

  /** The process of the cgroup with the most resident memory. */
  protected largestProcess(dir: string): Omit<JobProcess, "total"> | undefined {
    let top: Omit<JobProcess, "total"> | undefined;
    for (const pid of this.pids(dir)) {
      const status = this.read(join(this.proc, pid, "status"));
      const kb = /^VmRSS:\s+(\d+)\s+kB/m.exec(status)?.[1];
      if (!kb) continue;
      const rss = Number(kb) * 1024;
      if (top && rss <= top.rss) continue;
      const argv = this.read(join(this.proc, pid, "cmdline"))
        .split("\0")
        .filter(Boolean)
        .join(" ");
      const name = /^Name:\s+(.+)$/m.exec(status)?.[1] ?? pid;
      const command = argv || name;
      top = {
        pid: Number(pid),
        command: command.length > 120 ? `${command.slice(0, 119)}…` : command,
        rss,
      };
    }
    return top;
  }

  protected pids(dir: string): string[] {
    return this.read(join(dir, "cgroup.procs"))
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
  }

  protected read(path: string): string {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return "";
    }
  }

  /**
   * `runners:memoryMax` in bytes: a share of `total` (`50%`), a size (`16G`,
   * `512M`, a plain number of bytes), or undefined for `off`.
   */
  public static parseMemoryMax(
    value: string,
    total: number,
  ): number | undefined {
    const text = value.trim();
    if (/^off$/i.test(text)) return undefined;
    const share = /^(\d+(?:\.\d+)?)%$/.exec(text);
    if (share) {
      return Math.floor((total * Math.min(Number(share[1]), 100)) / 100);
    }
    const size = /^(\d+(?:\.\d+)?)\s*([KMGT]?)$/i.exec(text);
    if (!size)
      throw new AlephaError(`runners:memoryMax "${value}" is not a size`);
    const unit = size[2]!.toUpperCase();
    const power = unit ? "KMGT".indexOf(unit) + 1 : 0;
    return Math.floor(Number(size[1]) * 1024 ** power);
  }

  /** A size for a person: `16 GB`, `512 MB`. */
  public static formatBytes(bytes: number): string {
    const units = ["B", "KB", "MB", "GB", "TB"];
    let value = bytes;
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
      value /= 1024;
      unit++;
    }
    const rounded =
      value >= 10 || unit === 0
        ? Math.round(value)
        : Math.round(value * 10) / 10;
    return `${rounded} ${units[unit]}`;
  }
}
