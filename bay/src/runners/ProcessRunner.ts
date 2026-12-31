import { type ChildProcess, spawn } from "node:child_process";
import { accessSync, constants, existsSync, statSync } from "node:fs";
import { userInfo } from "node:os";
import { join, sep } from "node:path";

import { AlephaError, $inject } from "alepha";

import { DockerClient } from "../apps/DockerClient.ts";
import { ConfigStore } from "../config/ConfigStore.ts";
import { BayDocs } from "../core/BayDocs.ts";
import { AGENT_ADAPTERS, adapterNames } from "../helpers/adapters.ts";

/** Who a job runs as. */
export interface JobsUser {
  name: string;
  uid: number;
  gid: number;
  home: string;
  /** Bay's own user: Bay is not root, so it runs jobs as itself. */
  asSelf: boolean;
  /**
   * The groups its jobs get, as `runners:docker` has them; the user's own,
   * as the system lists them, when absent.
   */
  groups?: number[];
}

/** A job's own temp folder (#Q6209), as `JobTemps` made it. */
export interface JobTemp {
  dir: string;
  /** It is also mounted over the `/tmp` the job's processes see. */
  overTmp?: boolean;
}

export interface RunOptions {
  cwd: string;
  env: Record<string, string>;
  temp?: JobTemp;
  timeoutMs?: number;
  stdin?: string;
}

export interface RunResult {
  stdout: string;
  stderr: string;
  code: number | null;
}

/**
 * Runs a job's processes on this host: as the jobs user when Bay is root,
 * as Bay's own user otherwise. The jobs user is a guard against accidents
 * (a job writing over Bay's files, a job as root), not a security boundary:
 * there is no sandbox, and a job has that user's shell, network and
 * sign-ins.
 *
 * Every process starts in its own process group, so a kill reaches what it
 * started; a descendant that left the group (`setsid`, a daemon) survives
 * the kill, and its open pipes do not hold the job: the wait ends on the
 * process's exit.
 */
export class ProcessRunner {
  public static readonly KILL_GRACE_MILLIS = 10_000;
  /** Where a job's user is explained, for the refusals below (#Q5268). */
  protected static readonly JOBS_USER_DOCS = "lore-connector#who-a-job-runs-as";
  /**
   * The shell that puts a job in its cgroup, then becomes the job: `$1` is the
   * cgroup, the rest the command.
   */
  protected static readonly JOIN_CGROUP =
    'echo 0 2>/dev/null > "$1/cgroup.procs" || echo "bay: the job could not join its cgroup $1 and runs without its memory cap" >&2; shift; exec "$@"';
  /**
   * The shell that puts a job's temp folder over its `/tmp`, then becomes the
   * job: `$1` is `mount`, `$2` `stat`, `$3` the folder, `$4` the jobs user's
   * uid, the rest the command. Root runs it, so both tools are absolute paths
   * of the system's, and what got mounted has to be the jobs user's: the
   * folder sits where that user may have put a link instead.
   */
  protected static readonly MOUNT_TMP =
    '"$1" --bind "$3" /tmp && [ "$("$2" -c %u /tmp)" = "$4" ] || { echo "bay: the job could not get a /tmp of its own" >&2; exit 97; }; shift 4; exec "$@"';
  protected static readonly USER_PATTERN = /^[a-z_][a-z0-9_-]{0,31}\$?$/i;
  protected static readonly SYSTEM_PATH = [
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
  ];
  protected static readonly TMP_TOOLS = ["unshare", "mount", "stat"] as const;

  protected readonly config = $inject(ConfigStore);
  protected readonly docker = $inject(DockerClient);

  /** Seams for the tests; what the process is in production. */
  public selfUid: number = process.getuid?.() ?? 1000;
  public jobsBase?: string;

  public get switchUser(): boolean {
    return this.selfUid === 0;
  }

  /**
   * The jobs user: `runners:user` when Bay is root, which never names root
   * nor Bay's own user; Bay's own user otherwise, which `runners:user` may
   * only repeat.
   */
  public async jobsUser(): Promise<JobsUser> {
    const configured = this.config.current.runners.user;
    if (!this.switchUser) {
      const me = userInfo();
      if (configured && configured !== me.username) {
        throw new AlephaError(
          `bay runs as ${me.username} and cannot run a job as ${configured}: a jobs user is for a Bay running as root (bay del runners:user); ${BayDocs.seeDocs(ProcessRunner.JOBS_USER_DOCS)}`,
        );
      }
      return {
        name: me.username,
        uid: me.uid,
        gid: me.gid,
        home: me.homedir,
        asSelf: true,
      };
    }
    if (!configured) {
      throw new AlephaError(
        `this Bay runs as root and has no jobs user: run \`sudo bay runners setup --user <name>\` with a dedicated Unix user first; ${BayDocs.seeDocs(ProcessRunner.JOBS_USER_DOCS)}`,
      );
    }
    const user = await this.lookupUser(configured);
    ProcessRunner.checkJobsUser(user, this.selfUid);
    return { ...user, groups: await this.jobGroups(user) };
  }

  /**
   * The groups a root Bay gives a job (#Q6702): the user's own, with the
   * groups that open Docker added when `runners:docker` is on and left out
   * when it is off, whatever the host's `/etc/group` says of the user.
   */
  protected async jobGroups(user: JobsUser): Promise<number[]> {
    const out = await this.capture("id", ["-G", "--", user.name]);
    if (out.code !== 0) {
      throw new AlephaError(
        `the groups of the jobs user "${user.name}" could not be read: ${ProcessRunner.cut(out.stderr.trim(), 300)}`,
      );
    }
    const docker = await this.dockerGroups();
    const own = out.stdout
      .trim()
      .split(/\s+/)
      .map(Number)
      .filter((gid) => !docker.includes(gid));
    return this.config.current.runners.docker ? [...own, ...docker] : own;
  }

  /**
   * The groups that open Docker on this host: the socket's, and the one
   * named `docker`, which owns the socket once the daemon starts. Never
   * root's: a socket only root may open stays closed to jobs.
   */
  protected async dockerGroups(): Promise<number[]> {
    const gids = new Set<number>();
    try {
      gids.add(statSync(this.docker.socket).gid);
    } catch {
      // no socket: Docker is not running, or not here
    }
    const group = await this.capture("getent", ["group", "docker"]).catch(
      () => undefined,
    );
    const gid = Number(group?.stdout.split(":")[2]);
    if (group?.code === 0 && gid) gids.add(gid);
    gids.delete(0);
    return [...gids];
  }

  /**
   * Whether a job of `user` can use Docker right now, tried as that user;
   * undefined when this host has no Docker socket.
   */
  public async reachesDocker(user: JobsUser): Promise<boolean | undefined> {
    const { socket } = this.docker;
    if (!existsSync(socket)) return undefined;
    const out = await this.run(
      user,
      "/bin/sh",
      ["-c", 'test -r "$1" && test -w "$1"', "sh", socket],
      { cwd: "/", env: this.env(user), timeoutMs: 15_000 },
    );
    return out.code === 0;
  }

  public async lookupUser(name: string): Promise<JobsUser> {
    if (!ProcessRunner.USER_PATTERN.test(name)) {
      throw new AlephaError(`"${name}" is not a Unix user name`);
    }
    const id = async (flag: string) => {
      const out = await this.capture("id", [flag, "--", name]);
      if (out.code !== 0) {
        throw new AlephaError(
          `the jobs user "${name}" does not exist on this host; ${BayDocs.seeDocs(ProcessRunner.JOBS_USER_DOCS)}`,
        );
      }
      return Number(out.stdout.trim());
    };
    const uid = await id("-u");
    const gid = await id("-g");
    let home = "";
    const passwd = await this.capture("getent", ["passwd", name]).catch(
      () => undefined,
    );
    if (passwd?.code === 0) home = passwd.stdout.trim().split(":")[5] ?? "";
    if (!home) {
      const out = await this.capture("sh", [
        "-c",
        'eval echo "~$1"',
        "sh",
        name,
      ]);
      home = out.stdout.trim();
    }
    if (!home.startsWith("/")) {
      throw new AlephaError(
        `the jobs user "${name}" has no home directory; ${BayDocs.seeDocs(ProcessRunner.JOBS_USER_DOCS)}`,
      );
    }
    return { name, uid, gid, home, asSelf: false };
  }

  /** Where a user's workspaces, mirrors and trees live. */
  public base(user: JobsUser): string {
    return (
      this.jobsBase ??
      this.config.current.runners.workDir ??
      join(user.home, "bay-jobs")
    );
  }

  /**
   * The PATH a job runs with: `runners:path` as `bay runners setup`
   * recorded it, then the agents' home bins it lacks; or the system's
   * directories when none was recorded.
   */
  public pathDirs(home: string): string[] {
    const configured = this.config.current.runners.path;
    const dirs = configured ? configured.split(":").filter(Boolean) : [];
    for (const name of adapterNames()) {
      for (const rel of AGENT_ADAPTERS[name]!.homeBin)
        dirs.push(join(home, rel));
    }
    if (!configured) dirs.push(...ProcessRunner.SYSTEM_PATH);
    return [...new Set(dirs)];
  }

  public lookPath(home: string, name: string): string {
    for (const dir of this.pathDirs(home)) {
      const path = join(dir, name);
      try {
        if (statSync(path).isFile()) {
          accessSync(path, constants.X_OK);
          return path;
        }
      } catch {
        // not here
      }
    }
    throw new AlephaError(
      `${name} is not on the jobs user's PATH (${this.pathDirs(home).join(":")})`,
    );
  }

  public env(
    user: JobsUser,
    extra: Record<string, string> = {},
  ): Record<string, string> {
    return {
      HOME: user.home,
      USER: user.name,
      LOGNAME: user.name,
      PATH: this.pathDirs(user.home).join(":"),
      LANG: "C.UTF-8",
      GIT_TERMINAL_PROMPT: "0",
      CI: "1",
      ...this.dockerEnv(),
      ...extra,
    };
  }

  /** Where a job finds Docker, when Bay was told of another socket. */
  protected dockerEnv(): Record<string, string> {
    const { socket } = this.docker;
    return this.config.current.runners.docker &&
      socket !== DockerClient.DEFAULT_DOCKER_SOCKET
      ? { DOCKER_HOST: `unix://${socket}` }
      : {};
  }

  /**
   * Start a process as the jobs user, in its own process group. With
   * `cgroup`, it joins that cgroup before it execs anything (#Q5210): a
   * shell writes its own pid there, then execs the command, so the pid and
   * the process group stay the ones Bay started. A cgroup it cannot join
   * runs it outside, said on its stderr. With `temp`, its temp files go to
   * that folder (#Q6209), unless its own environment says otherwise.
   */
  public spawn(
    user: JobsUser,
    bin: string,
    args: string[],
    options: {
      cwd: string;
      env: Record<string, string>;
      cgroup?: string;
      temp?: JobTemp;
    },
  ): ChildProcess {
    let [file, argv] =
      this.switchUser && !user.asSelf
        ? [
            this.setpriv(),
            [
              `--reuid=${user.uid}`,
              `--regid=${user.gid}`,
              ProcessRunner.groupsFlag(user),
              "--",
              bin,
              ...args,
            ],
          ]
        : [bin, args];
    const { temp } = options;
    if (temp?.overTmp) {
      [file, argv] = this.withTmp(user, temp.dir, file, argv);
    }
    if (options.cgroup) {
      argv = [
        "-c",
        ProcessRunner.JOIN_CGROUP,
        "bay-job",
        options.cgroup,
        file,
        ...argv,
      ];
      file = "/bin/sh";
    }
    return spawn(file, argv, {
      cwd: options.cwd,
      env: temp
        ? { TMPDIR: temp.dir, TMP: temp.dir, TEMP: temp.dir, ...options.env }
        : options.env,
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
  }

  /**
   * A command in a mount namespace of its own, `dir` over its `/tmp`: nothing
   * of it shows on the host, and it goes with its last process. `slave`, so
   * what the host mounts or unmounts meanwhile still reaches the job.
   */
  protected withTmp(
    user: JobsUser,
    dir: string,
    file: string,
    argv: string[],
  ): [string, string[]] {
    const [unshare, mount, stat] = ProcessRunner.TMP_TOOLS.map((name) => {
      const path = this.systemTool(name);
      if (!path) throw new AlephaError(`this host has no ${name}`);
      return path;
    }) as [string, string, string];
    return [
      unshare,
      [
        "--mount",
        "--propagation",
        "slave",
        "--",
        "/bin/sh",
        "-c",
        ProcessRunner.MOUNT_TMP,
        "bay-job",
        mount,
        stat,
        dir,
        String(user.uid),
        file,
        ...argv,
      ],
    ];
  }

  /**
   * Why a job may not get `dir` as its `/tmp`, or undefined when it may:
   * tried once for real, since a container or an older kernel may refuse
   * root the mount.
   */
  public async privateTmpRefusal(
    user: JobsUser,
    dir: string,
  ): Promise<string | undefined> {
    if (!this.switchUser || user.asSelf) {
      return "only a Bay running as root may mount one";
    }
    if (process.platform !== "linux") return "it needs Linux";
    const missing = ProcessRunner.TMP_TOOLS.find((n) => !this.systemTool(n));
    if (missing) return `this host has no ${missing}`;
    // Under the job's own /tmp, what the job needs there would be hidden.
    const hidden = [
      user.home,
      this.base(user),
      ...this.pathDirs(user.home),
    ].find((path) => `${path}${sep}`.startsWith("/tmp/"));
    if (hidden) return `jobs need ${hidden}, which is under it`;
    const [file, argv] = this.withTmp(user, dir, "/bin/sh", ["-c", ":"]);
    try {
      const out = await this.capture(file, argv);
      if (out.code === 0) return undefined;
      return ProcessRunner.cut(
        out.stderr.trim() || `unshare exited with status ${out.code}`,
        300,
      );
    } catch (error) {
      return (error as Error).message;
    }
  }

  protected systemTool(name: string): string | undefined {
    return ProcessRunner.SYSTEM_PATH.map((dir) => join(dir, name)).find((p) =>
      ProcessRunner.isExecutable(p),
    );
  }

  /**
   * How a root Bay drops to the jobs user: `setpriv` (util-linux), which
   * sets the uid, the gid and the job's groups, then execs the job, so
   * its pid and process group stay the ones Bay started. Bun's
   * `child_process` takes `uid` and `gid` and ignores them, which would run
   * the job as root.
   */
  protected setpriv(): string {
    const found = [
      "/usr/bin/setpriv",
      "/bin/setpriv",
      "/usr/sbin/setpriv",
    ].find((p) => ProcessRunner.isExecutable(p));
    if (!found) {
      throw new AlephaError(
        `a Bay running as root runs jobs as its jobs user through setpriv (util-linux), which this host lacks: install util-linux; ${BayDocs.seeDocs(ProcessRunner.JOBS_USER_DOCS)}`,
      );
    }
    return found;
  }

  /** Signal a process group: TERM, or KILL when `hard`. */
  public killGroup(pid: number | undefined, hard = false): void {
    if (!pid) return;
    try {
      process.kill(-pid, hard ? "SIGKILL" : "SIGTERM");
    } catch {
      // the group is gone
    }
  }

  /**
   * Run one command as the jobs user to its end, its output collected. A
   * timeout kills its group, TERM then KILL.
   */
  public run(
    user: JobsUser,
    bin: string,
    args: string[],
    options: RunOptions,
  ): Promise<RunResult> {
    return new Promise((resolve, reject) => {
      const child = this.spawn(user, bin, args, options);
      let stdout = "";
      let stderr = "";
      child.stdout?.setEncoding("utf8").on("data", (d: string) => {
        if (stdout.length < 8 * 1024 * 1024) stdout += d;
      });
      child.stderr?.setEncoding("utf8").on("data", (d: string) => {
        if (stderr.length < 1024 * 1024) stderr += d;
      });
      child.stdin?.on("error", () => {});
      child.stdin?.end(options.stdin ?? "");
      let timer: ReturnType<typeof setTimeout> | undefined;
      let hard: ReturnType<typeof setTimeout> | undefined;
      if (options.timeoutMs) {
        timer = setTimeout(() => {
          this.killGroup(child.pid);
          hard = setTimeout(
            () => this.killGroup(child.pid, true),
            ProcessRunner.KILL_GRACE_MILLIS,
          );
        }, options.timeoutMs);
      }
      child.on("error", (error) => {
        clearTimeout(timer);
        clearTimeout(hard);
        reject(error);
      });
      child.on("exit", (code) => {
        clearTimeout(timer);
        clearTimeout(hard);
        // Output a descendant still holds is not waited for.
        setTimeout(() => resolve({ stdout, stderr, code }), 20);
      });
    });
  }

  /**
   * Run a system command (`mkdir`, `rm`, `ln`, `chmod`) as the jobs user, and
   * fail on a non-zero exit. Everything under the jobs base is that user's:
   * Bay as root never creates or removes there itself, so a link the user
   * planted gives root nothing to follow.
   */
  public async asJobsUser(
    user: JobsUser,
    name: string,
    ...args: string[]
  ): Promise<void> {
    const bin = this.systemTool(name);
    if (!bin) throw new AlephaError(`${name} is not installed on this host`);
    const out = await this.run(user, bin, args, {
      cwd: user.home,
      env: this.env(user),
      timeoutMs: 60_000,
    });
    if (out.code !== 0) {
      throw new AlephaError(
        `${name} exited with status ${out.code}: ${ProcessRunner.cut((out.stdout + out.stderr).trim(), 300)}`,
      );
    }
  }

  /** Run a host command as Bay itself, for lookups. */
  public capture(name: string, args: string[]): Promise<RunResult> {
    return new Promise((resolve, reject) => {
      const child = spawn(name, args, { stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      child.stdout.setEncoding("utf8").on("data", (d: string) => (stdout += d));
      child.stderr.setEncoding("utf8").on("data", (d: string) => (stderr += d));
      child.on("error", reject);
      child.on("close", (code) => resolve({ stdout, stderr, code }));
    });
  }

  /**
   * Run one of the jobs user's tools (on its PATH, `gh` through the job's
   * wrapper when one is given) for 15 s at most.
   */
  public async tool(
    user: JobsUser,
    binary: string,
    args: string[],
    env: Record<string, string> = {},
    bin?: string,
  ): Promise<RunResult> {
    return this.run(user, bin ?? this.lookPath(user.home, binary), args, {
      cwd: user.home,
      env: this.env(user, env),
      timeoutMs: 15_000,
    });
  }

  protected static groupsFlag(user: JobsUser): string {
    if (!user.groups) return "--init-groups";
    return user.groups.length > 0
      ? `--groups=${user.groups.join(",")}`
      : "--clear-groups";
  }

  /**
   * A jobs user is never root and never the user Bay runs as.
   */
  public static checkJobsUser(user: JobsUser, selfUid: number): void {
    if (user.uid === 0) {
      throw new AlephaError(
        `jobs never run as root: name a dedicated user instead of ${user.name}`,
      );
    }
    if (user.uid === selfUid) {
      throw new AlephaError(
        `jobs never run as the user bay runs as (${user.name}): name a dedicated user`,
      );
    }
  }

  public static cut(text: string, n: number): string {
    const chars = Array.from(text);
    return chars.length <= n ? text : `${chars.slice(0, n - 1).join("")}…`;
  }

  protected static isExecutable(path: string): boolean {
    try {
      accessSync(path, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  }
}
