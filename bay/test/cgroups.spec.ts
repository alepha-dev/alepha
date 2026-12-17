import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Alepha } from "alepha";
import { BunShellProvider, ShellProvider } from "alepha/system";

import { ConfigStore } from "../src/config/ConfigStore.ts";
import {
  formatBytes,
  JobCgroups,
  parseMemoryMax,
} from "../src/runners/JobCgroups.ts";
import { ProcessRunner } from "../src/runners/ProcessRunner.ts";
import { ServiceFiles } from "../src/upgrade/ServiceFiles.ts";

/**
 * A job's own cgroup and memory cap (#Q5210), against a cgroup v2 tree laid
 * out in a temporary folder: what Bay writes where. The kernel's side (an
 * OOM kill confined to the job's cgroup) needs a delegated cgroup, which a
 * spec does not have.
 */
const GB = 1024 ** 3;
const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

const tree = async (
  own: string,
  controllers = "cpuset cpu io memory pids",
): Promise<{ mount: string; root: string; cgroups: JobCgroups }> => {
  const base = realpathSync(await mkdtemp(join(tmpdir(), "bay-cgroups-")));
  dirs.push(base);
  const mount = join(base, "cgroup");
  const root = join(mount, own);
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "cgroup.controllers"), controllers);
  await writeFile(join(root, "cgroup.procs"), "4242\n");
  await writeFile(join(root, "cgroup.subtree_control"), "");
  await writeFile(join(base, "self"), `0::${own}\n`);
  const alepha = Alepha.create();
  const config = alepha.inject(ConfigStore);
  await config.load(join(base, "config.json"));
  const cgroups = alepha.inject(JobCgroups);
  cgroups.mount = mount;
  cgroups.selfCgroupFile = join(base, "self");
  cgroups.platform = "linux";
  cgroups.totalMemory = () => 32 * GB;
  cgroups.rmdir = (dir) => rmSync(dir, { recursive: true, force: true });
  cgroups.underSystemd = () => true;
  cgroups.delegated = () => true;
  return { mount, root, cgroups };
};

describe("runners:memoryMax", () => {
  it("reads a share of the host's memory, a size, or off", () => {
    expect(parseMemoryMax("50%", 32 * GB)).toBe(16 * GB);
    expect(parseMemoryMax("16G", 32 * GB)).toBe(16 * GB);
    expect(parseMemoryMax("512M", 32 * GB)).toBe(512 * 1024 ** 2);
    expect(parseMemoryMax("1.5g", 32 * GB)).toBe(1.5 * GB);
    expect(parseMemoryMax("1073741824", 32 * GB)).toBe(GB);
    expect(parseMemoryMax("off", 32 * GB)).toBeUndefined();
    expect(() => parseMemoryMax("lots", 32 * GB)).toThrow("is not a size");
    expect(formatBytes(16 * GB)).toBe("16 GB");
    expect(formatBytes(1.5 * GB)).toBe("1.5 GB");
  });

  it("refuses a value that is not one with bay set", async () => {
    const base = realpathSync(await mkdtemp(join(tmpdir(), "bay-cgroups-")));
    dirs.push(base);
    const config = Alepha.create().inject(ConfigStore);
    const file = join(base, "config.json");
    await config.load(file);
    await config.set(file, "runners:memoryMax", "12G");
    await config.set(file, "runners:memoryMax", "100%");
    const refused = (value: string) =>
      config
        .set(file, "runners:memoryMax", value)
        .then(() => undefined)
        .catch((error: Error) => error.message);
    expect(await refused("lots")).toContain("a share of the host's memory");
    expect(await refused("100.5%")).toContain("a share of the host's memory");
    expect(await refused("0%")).toContain("a share of the host's memory");
    // A cap that would kill every job as it starts.
    expect(await refused("0")).toContain("at least 64M");
    expect(await refused("1")).toContain("at least 64M");
    expect(await refused("32M")).toContain("at least 64M");
  });
});

describe("JobCgroups", () => {
  it("moves Bay into a leaf, hands the memory controller down, and caps each job", async () => {
    const { root, cgroups } = await tree("/system.slice/bay.service");
    cgroups.setup();
    expect(cgroups.status()).toEqual({ memoryMax: 16 * GB });
    // Every process of the service's cgroup went to its leaf, since cgroup
    // v2 hands controllers down only from a cgroup with no process in it.
    expect(readFileSync(join(root, "daemon", "cgroup.procs"), "utf8")).toBe(
      "4242",
    );
    expect(readFileSync(join(root, "cgroup.subtree_control"), "utf8")).toBe(
      "+memory",
    );
    expect(
      readFileSync(join(root, "jobs", "cgroup.subtree_control"), "utf8"),
    ).toBe("+memory");

    await writeFile(join(root, "jobs", "memory.oom.group"), "");
    const job = cgroups.create("job-1");
    expect(job?.dir).toBe(join(root, "jobs", "job-1"));
    expect(readFileSync(join(job!.dir, "memory.max"), "utf8")).toBe(
      String(16 * GB),
    );
    expect(job!.oomKilled()).toBe(false);
    await writeFile(
      join(job!.dir, "memory.events"),
      "low 0\nhigh 0\nmax 12\noom 1\noom_kill 1\noom_group_kill 0\n",
    );
    expect(job!.oomKilled()).toBe(true);
    await job!.remove();
    expect(existsSync(job!.dir)).toBe(false);
  });

  it("remembers the largest process at the job's most-memory sample, and reads its peak (#Q5271)", async () => {
    const { mount, root, cgroups } = await tree("/system.slice/bay.service");
    cgroups.setup();
    const proc = join(mount, "..", "proc");
    cgroups.proc = proc;
    const ps = async (pid: number, kb: number, argv: string[]) => {
      await mkdir(join(proc, String(pid)), { recursive: true });
      await writeFile(
        join(proc, String(pid), "status"),
        `Name:\t${argv[0]}\nVmRSS:\t  ${kb} kB\n`,
      );
      await writeFile(join(proc, String(pid), "cmdline"), argv.join("\0"));
    };
    const job = cgroups.create("job-1")!;
    expect(job.largest()).toBeUndefined();
    expect(job.peak()).toBeUndefined();

    await ps(10, 300 * 1024, ["claude", "-p"]);
    await ps(11, 4 * 1024 * 1024, ["node", "tsc", "--noEmit"]);
    await writeFile(join(job.dir, "cgroup.procs"), "10\n11\n");
    await writeFile(join(job.dir, "memory.current"), String(5 * GB));
    job.sample();
    expect(job.largest()).toEqual({
      pid: 11,
      command: "node tsc --noEmit",
      rss: 4 * GB,
      total: 5 * GB,
    });

    // Less memory than the job's most: the sample keeps the earlier one.
    await ps(12, 2 * 1024 * 1024, ["vitest"]);
    await writeFile(join(job.dir, "cgroup.procs"), "10\n12\n");
    await writeFile(join(job.dir, "memory.current"), String(3 * GB));
    job.sample();
    expect(job.largest()?.command).toBe("node tsc --noEmit");

    await writeFile(join(job.dir, "memory.peak"), String(6 * GB));
    expect(job.peak()).toBe(6 * GB);
    await job.remove();
    expect(existsSync(join(root, "jobs", "job-1"))).toBe(false);
  });

  it("finds the delegated cgroup again from its leaf, and removes the job cgroups a previous Bay left", async () => {
    const { root, cgroups } = await tree("/system.slice/bay.service");
    await mkdir(join(root, "jobs", "left-over"), { recursive: true });
    await writeFile(join(root, "jobs", "left-over", "cgroup.kill"), "");
    await mkdir(join(root, "daemon"), { recursive: true });
    await writeFile(
      join(cgroups.selfCgroupFile),
      "0::/system.slice/bay.service/daemon\n",
    );
    cgroups.setup();
    expect(cgroups.jobsDir).toBe(join(root, "jobs"));
    await Bun.sleep(50);
    expect(existsSync(join(root, "jobs", "left-over"))).toBe(false);
  });

  it("runs jobs uncapped, saying why, off a service's own cgroup, without the memory controller, or when off", async () => {
    const container = await tree("/");
    container.cgroups.setup(false);
    expect(container.cgroups.status().off).toContain(
      "does not run in a service's own cgroup",
    );
    expect(container.cgroups.create("job-1")).toBeUndefined();

    const undelegated = await tree("/system.slice/bay.service", "cpu pids");
    undelegated.cgroups.setup(false);
    expect(undelegated.cgroups.status().off).toContain("Delegate=yes");

    // A Bay systemd did not start (one a job ran, a spec's) never touches
    // the cgroup it finds itself in.
    const nested = await tree("/system.slice/bay.service");
    nested.cgroups.underSystemd = () => false;
    nested.cgroups.setup(false);
    expect(nested.cgroups.status().off).toContain(
      "not started by its systemd unit",
    );
    expect(existsSync(join(nested.root, "daemon"))).toBe(false);

    // The memory controller shows with systemd's own accounting: only the
    // unit's Delegate property says the cgroup is Bay's to divide.
    const upgraded = await tree("/system.slice/bay.service");
    upgraded.cgroups.delegated = () => false;
    upgraded.cgroups.setup(false);
    expect(upgraded.cgroups.status().off).toContain("does not delegate");
    expect(existsSync(join(upgraded.root, "daemon"))).toBe(false);

    const mac = await tree("/system.slice/bay.service");
    mac.cgroups.platform = "darwin";
    mac.cgroups.setup(false);
    expect(mac.cgroups.status().off).toContain("Linux");

    const off = await tree("/system.slice/bay.service");
    off.cgroups.setup();
    await off.cgroups["config"].set(
      join(off.mount, "..", "config.json"),
      "runners:memoryMax",
      "off",
    );
    await off.cgroups["config"].reload();
    expect(off.cgroups.status()).toEqual({ off: "runners:memoryMax is off" });
    expect(off.cgroups.create("job-1")).toBeUndefined();
  });
});

describe("ProcessRunner with a cgroup", () => {
  it("puts the process in its cgroup before it runs, and runs it anyway when it cannot", async () => {
    const base = realpathSync(await mkdtemp(join(tmpdir(), "bay-cgroups-")));
    dirs.push(base);
    const runner = Alepha.create().inject(ProcessRunner);
    const user = await runner.jobsUser().catch(() => undefined);
    if (!user) return; // as root with no jobs user: runners-root covers it
    const run = (cgroup: string) =>
      new Promise<{ out: string; err: string; pid?: number }>((resolve) => {
        const child = runner.spawn(user, "/bin/sh", ["-c", "echo $$"], {
          cwd: base,
          env: { PATH: "/usr/bin:/bin" },
          cgroup,
        });
        let out = "";
        let err = "";
        child.stdout?.on("data", (d) => (out += d));
        child.stderr?.on("data", (d) => (err += d));
        child.stdin?.end();
        child.on("exit", () => resolve({ out, err, pid: child.pid }));
      });
    const joined = await run(base);
    expect(readFileSync(join(base, "cgroup.procs"), "utf8")).toBe("0\n");
    // The command replaced the shell: same pid, so the same process group.
    expect(joined.out.trim()).toBe(String(joined.pid));
    expect(joined.err).toBe("");

    const missing = await run(join(base, "nowhere"));
    expect(missing.out.trim()).toBe(String(missing.pid));
    expect(missing.err).toContain("runs without its memory cap");
  });
});

describe("the service unit", () => {
  const OLD = [
    "# Written by bay install. `bay install` rewrites it; edit a drop-in instead.",
    "[Unit]",
    "Description=Bay, the Alepha machine agent",
    "",
    "[Service]",
    "Type=simple",
    "ExecStart=/opt/custom/bay start --foreground",
    "KillMode=mixed",
    "TimeoutStopSec=60",
    "",
    "[Install]",
    "WantedBy=multi-user.target",
    "",
  ].join("\n");

  it("carries OOMPolicy=continue and Delegate=yes", () => {
    const files = Alepha.create()
      .with({ provide: ShellProvider, use: BunShellProvider })
      .inject(ServiceFiles);
    const unit = files.systemdUnit(
      {
        root: "/opt/bay",
        bunRoot: "/opt/bay/bun",
        bunCurrent: "/opt/bay/bun/current",
        versions: "/opt/bay/versions",
        current: "/opt/bay/current",
        shim: "/usr/local/bin/bay",
      },
      {
        mode: "system",
        config: "/etc/bay/config.json",
        state: "/var/lib/bay/state.json",
        socket: "/run/bay/control.sock",
        pidFile: "/run/bay/bay.pid",
        dataDir: "/var/lib/bay",
      },
    );
    expect(unit).toContain("\nOOMPolicy=continue\n");
    expect(unit).toContain("\nDelegate=yes\n");
    expect(ServiceFiles.withRequiredLines(unit)).toBeUndefined();
  });

  it("adds the lines an older unit lacks to its [Service] section, its ExecStart kept, once", () => {
    const next = ServiceFiles.withRequiredLines(OLD);
    expect(next).toBe(
      OLD.replace(
        "TimeoutStopSec=60\n",
        "TimeoutStopSec=60\nOOMPolicy=continue\nDelegate=yes\n",
      ),
    );
    expect(ServiceFiles.withRequiredLines(next!)).toBeUndefined();
    // A line an owner set otherwise is theirs.
    expect(
      ServiceFiles.withRequiredLines(
        OLD.replace("KillMode=mixed", "KillMode=mixed\nOOMPolicy=kill"),
      ),
    ).toContain("TimeoutStopSec=60\nDelegate=yes\n");
  });
});
