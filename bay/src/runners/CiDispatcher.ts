import type { ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, realpathSync, type Stats } from "node:fs";
import { createConnection } from "node:net";
import { availableParallelism } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

import type { MachineJobCiStep } from "@lore/core/machine";
import { AlephaError, $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";

import { ContainerSpecBuilder } from "../apps/ContainerSpecBuilder.ts";
import { DockerClient } from "../apps/DockerClient.ts";
import type { CiJobSpec } from "../helpers/jobSpec.ts";
import { AgentRunner, type RunJob, type RunOutcome } from "./AgentRunner.ts";
import { GitCli } from "./GitCli.ts";
import { GitCredentials } from "./GitCredentials.ts";
import { type JobCgroup, JobCgroups } from "./JobCgroups.ts";
import type { JobLog } from "./JobLog.ts";
import { type JobsUser, type JobTemp, ProcessRunner } from "./ProcessRunner.ts";
import { WorkspaceLocks } from "./WorkspaceLocks.ts";
import { Workspaces } from "./Workspaces.ts";

/** A `node_modules` a job holds for itself, and the cache it came from. */
interface MovedCache {
  relPath: string;
  target: string;
  cacheDir: string;
}

/**
 * Executes `kind: "ci"` jobs on Bay's `write` lane (#Q5505):
 *
 * 1. Prepares a writable ephemeral checkout via `Workspaces.prepareCi`
 *    and immediately drops the checkout `GitCredentials` before step 1 runs.
 * 2. Starts optional per-job Docker `services` on loopback ephemeral ports.
 * 3. Gives the checkout its declared `cachePaths` from
 *    `<base>/<project>/.ci-cache/<repo>/<hash>`: a symlink, except a
 *    `node_modules`, which is moved in and, once the job passed, moved back.
 * 4. Runs steps sequentially inside `JobCgroups` using `bash -eo pipefail`
 *    (falling back to `/bin/sh -e`), merging child `stdout` and `stderr`
 *    chronologically into `JobLog`'s `stdout` stream bracketed by
 *    `::group::<index>:<name>` / `::endgroup::<index>:<exitCode>:<durationMs>`.
 * 5. Unconditionally tears down service containers and removes the ephemeral
 *    checkout in `finally`.
 */
export class CiDispatcher {
  public static readonly SERVICE_READY_TIMEOUT_MS = 60_000;
  public static readonly SERVICE_MEMORY_BYTES = 512 * 1024 * 1024;
  public static readonly SERVICE_PIDS_LIMIT = 256;
  /**
   * Minimal capabilities restored after `CapDrop: ["ALL"]` so official
   * database/cache images (`postgres`, `redis`, ...) can run their entrypoint
   * `chown` + privilege drop (`gosu`/`su-exec`) without failing EPERM (#Q5731).
   */
  public static readonly SERVICE_ADD_CAPABILITIES = [
    "CHOWN",
    "DAC_OVERRIDE",
    "FOWNER",
    "SETGID",
    "SETUID",
  ];

  protected readonly runner = $inject(ProcessRunner);
  protected readonly workspaces = $inject(Workspaces);
  protected readonly locks = $inject(WorkspaceLocks);
  protected readonly gitCli = $inject(GitCli);
  protected readonly cgroups = $inject(JobCgroups);
  protected readonly docker = $inject(DockerClient);
  protected readonly dateTime = $inject(DateTimeProvider);

  /** Seams for tests. */
  public killGraceMillis = ProcessRunner.KILL_GRACE_MILLIS;
  public serviceReadyTimeoutMs = CiDispatcher.SERVICE_READY_TIMEOUT_MS;
  public dockerSocketExists = () => existsSync(this.docker.socket);

  public async run(job: RunJob): Promise<RunOutcome> {
    if (job.spec.kind !== "ci") {
      throw new AlephaError(
        `CiDispatcher only runs kind "ci", got "${job.spec.kind}"`,
      );
    }
    const spec: CiJobSpec = job.spec;
    const { log } = job;
    const out: RunOutcome = {};
    const user = await this.runner.jobsUser();

    let credentials: GitCredentials | undefined;
    let releaseWorkspace: (() => Promise<string | undefined>) | undefined;
    const startedContainers: string[] = [];

    try {
      if (spec.github) {
        credentials = await GitCredentials.prepare(
          this.runner,
          user,
          job.id,
          spec.github,
          { repository: spec.source.repository },
        );
      }

      const prepared = await this.workspaces.prepareCi(
        { user, credentials, signal: job.signal, temp: job.temp },
        job.id,
        spec,
        log,
      );
      releaseWorkspace = prepared.release;
      out.commit = prepared.commit;
      if (prepared.commit || prepared.ref) {
        job.onPrepared?.({ commit: prepared.commit, ref: prepared.ref });
      }

      // Drop checkout credentials immediately before step 1 runs (#Q5505).
      if (credentials) {
        await credentials.drop(this.runner);
        credentials = undefined;
      }

      if (job.signal.aborted) return out;

      let serviceEnv: Record<string, string> = {};
      if (spec.services?.length) {
        serviceEnv = await this.startServices(
          job,
          spec,
          startedContainers,
          log,
        );
      }

      if (job.signal.aborted) return out;

      // After the services: a `node_modules` leaves the cache for the job,
      // and one that never ran a step would lose it for nothing.
      const moved = spec.cachePaths?.length
        ? await this.attachCaches(user, spec, prepared.dir, log)
        : [];

      if (job.signal.aborted) return out;

      await this.executeSteps(job, spec, out, {
        user,
        checkoutDir: prepared.dir,
        serviceEnv,
      });

      // A failed or stopped job may leave a half-installed folder: it is not
      // kept, and the next run installs again.
      if (out.exitCode === 0 && !job.signal.aborted) {
        await this.keepModules(user, moved, log);
      }

      return out;
    } finally {
      for (const container of startedContainers.toReversed()) {
        await this.docker
          .removeContainer(container, { volumes: true })
          .catch(() => {});
      }
      if (releaseWorkspace) {
        await releaseWorkspace().catch((error) => {
          log.note(`ci checkout cleanup failed: ${(error as Error).message}`);
        });
      }
      if (credentials) {
        await credentials.drop(this.runner).catch(() => {});
      }
      log.endRedaction();
    }
  }

  protected async attachCaches(
    user: JobsUser,
    spec: CiJobSpec,
    checkoutDir: string,
    log: JobLog,
  ): Promise<MovedCache[]> {
    const moved: MovedCache[] = [];
    const repoSlug = spec.repoSlug ?? "default";
    const cacheRoot = this.gitCli.ciCacheDir(user, spec.project, repoSlug);
    const realCheckout = realpathSync(checkoutDir);

    for (const relPath of spec.cachePaths ?? []) {
      const target = resolve(realCheckout, relPath);
      if (!target.startsWith(`${realCheckout}${sep}`)) {
        throw new AlephaError(
          `cache path "${relPath}" escapes or targets the checkout directory`,
        );
      }

      const parent = dirname(target);
      const relParent = relative(realCheckout, parent);
      if (relParent) {
        let cursor = realCheckout;
        for (const segment of relParent.split(sep)) {
          cursor = join(cursor, segment);
          let st: Stats;
          try {
            st = lstatSync(cursor);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") {
              break;
            }
            throw error;
          }
          if (st.isSymbolicLink()) {
            throw new AlephaError(
              `cache path "${relPath}" traverses a symbolic link`,
            );
          }
          if (!st.isDirectory()) {
            throw new AlephaError(
              `cache path "${relPath}" ancestor is not a directory`,
            );
          }
        }
      }

      const hash = createHash("sha256")
        .update(relPath)
        .digest("hex")
        .slice(0, 16);
      const cacheDir = join(cacheRoot, hash);
      const isModules = basename(target) === "node_modules";
      await this.runner.asJobsUser(
        user,
        "mkdir",
        "-p",
        "-m",
        "700",
        "--",
        isModules ? cacheRoot : cacheDir,
      );
      if (!isModules) {
        await this.runner
          .asJobsUser(user, "touch", "--", cacheDir)
          .catch(() => {});
      }

      await this.runner.asJobsUser(user, "mkdir", "-p", "--", parent);
      const realParent = realpathSync(parent);
      if (
        realParent !== realCheckout &&
        !realParent.startsWith(`${realCheckout}${sep}`)
      ) {
        throw new AlephaError(
          `cache path "${relPath}" parent resolves outside the checkout directory`,
        );
      }
      if (GitCli.pathExists(target)) {
        await this.runner.asJobsUser(user, "rm", "-rf", "--", target);
      }
      if (isModules) {
        moved.push({ relPath, target, cacheDir });
        const warm = await this.takeModules(user, cacheDir, target);
        log.step(warm ? `cache attached ${relPath}` : `cache empty ${relPath}`);
        continue;
      }
      await this.runner.asJobsUser(user, "ln", "-sfn", "--", cacheDir, target);
      log.step(`cache attached ${relPath}`);
    }
    return moved;
  }

  /**
   * Moves a cached `node_modules` into the checkout (#Q5938). It cannot be a
   * symlink: Node resolves a module to its real path and looks for its
   * dependencies from there, and a package manager writes relative links to
   * the workspaces. A rename costs nothing where a copy takes as long as an
   * install, and gives the folder to one job alone: another one running at
   * the same time finds no cache and installs.
   */
  protected async takeModules(
    user: JobsUser,
    cacheDir: string,
    target: string,
  ): Promise<boolean> {
    const unlock = await this.locks.mutex(GitCli.ciCacheKey(cacheDir));
    try {
      if (!GitCli.isDir(cacheDir)) return false;
      await this.runner.asJobsUser(user, "mv", "--", cacheDir, target);
      return true;
    } finally {
      unlock();
    }
  }

  /** Moves each `node_modules` a passed job leaves back into the cache. */
  protected async keepModules(
    user: JobsUser,
    moved: MovedCache[],
    log: JobLog,
  ): Promise<void> {
    // The deepest first: a cached folder may hold another one.
    for (const { relPath, target, cacheDir } of moved.toSorted(
      (a, b) => b.target.length - a.target.length,
    )) {
      const unlock = await this.locks.mutex(GitCli.ciCacheKey(cacheDir));
      try {
        const stat = lstatSync(target, { throwIfNoEntry: false });
        // Another job kept its own meanwhile: one is enough.
        if (!stat?.isDirectory() || GitCli.pathExists(cacheDir)) continue;
        // Its date is what the cleanup of unused caches reads. Set before
        // the move, so the folder is never seen there with an old one.
        await this.runner.asJobsUser(user, "touch", "--", target);
        await this.runner.asJobsUser(user, "mv", "--", target, cacheDir);
        log.step(`cache kept ${relPath}`);
      } catch (error) {
        log.note(`cache ${relPath} not kept: ${(error as Error).message}`);
      } finally {
        unlock();
      }
    }
  }

  protected async startServices(
    job: RunJob,
    spec: CiJobSpec,
    startedContainers: string[],
    log: JobLog,
  ): Promise<Record<string, string>> {
    if (!this.dockerSocketExists()) {
      throw new AlephaError(
        "Docker is not available on this machine, so CI jobs with services cannot run",
      );
    }
    const env: Record<string, string> = {};
    const jobPrefix = job.id.replace(/[^a-z0-9]/gi, "").slice(0, 12);

    for (const svc of spec.services ?? []) {
      if (job.signal.aborted) break;
      const containerName = `bay-ci-${jobPrefix}-${svc.name}`;
      startedContainers.push(containerName);
      log.step(`starting service ${svc.name} (${svc.image})`);
      await this.docker.create(
        containerName,
        {
          key: `ci-${job.id}-${svc.name}`,
          image: svc.image,
          env: svc.env ?? {},
          mounts: [],
          ports: svc.ports.map((containerPort) => ({
            containerPort,
            hostPort: 0,
          })),
          noRestart: true,
          dropCapabilities: true,
          addCapabilities: CiDispatcher.SERVICE_ADD_CAPABILITIES,
          nanoCpus: ContainerSpecBuilder.nanoCpusFor(availableParallelism()),
          memoryBytes: CiDispatcher.SERVICE_MEMORY_BYTES,
          pidsLimit: CiDispatcher.SERVICE_PIDS_LIMIT,
          extraLabels: { [DockerClient.CI_JOB_LABEL]: job.id },
        },
        job.signal,
      );

      const published = await this.docker.publishedPorts(containerName);
      const upper = svc.name.toUpperCase().replace(/[^A-Z0-9]+/g, "_");
      env[`SERVICES_${upper}_HOST`] = "127.0.0.1";
      const hostPorts: number[] = [];
      for (const containerPort of svc.ports) {
        const hostPort = published.get(containerPort);
        if (!hostPort) {
          throw new AlephaError(
            `service ${svc.name} did not publish port ${containerPort}`,
          );
        }
        hostPorts.push(hostPort);
        env[`SERVICES_${upper}_PORT_${containerPort}`] = String(hostPort);
      }

      const health = await this.docker.waitHealthy(
        containerName,
        this.serviceReadyTimeoutMs,
        job.signal,
      );
      if (health.declared) {
        if (health.error) {
          throw new AlephaError(
            `service ${svc.name} failed readiness: ${health.error}`,
          );
        }
      } else {
        const deadline = this.dateTime.nowMillis() + this.serviceReadyTimeoutMs;
        for (const hostPort of hostPorts) {
          await this.waitTcpPort(hostPort, deadline, job.signal, svc.name);
        }
      }
      log.step(`service ${svc.name} ready`);
    }

    return env;
  }

  protected async waitTcpPort(
    port: number,
    deadlineMs: number,
    signal: AbortSignal,
    serviceName: string,
  ): Promise<void> {
    for (;;) {
      if (signal.aborted) {
        throw new AlephaError(
          `aborted while waiting for service ${serviceName} on 127.0.0.1:${port}`,
        );
      }
      const connected = await new Promise<boolean>((resolveConn) => {
        const sock = createConnection({ host: "127.0.0.1", port });
        const done = (ok: boolean) => {
          sock.removeAllListeners();
          sock.destroy();
          resolveConn(ok);
        };
        sock.setTimeout(1000, () => done(false));
        sock.once("connect", () => done(true));
        sock.once("error", () => done(false));
      });
      if (connected) return;
      if (this.dateTime.nowMillis() > deadlineMs) {
        throw new AlephaError(
          `service ${serviceName} did not accept TCP connections on 127.0.0.1:${port} before timeout`,
        );
      }
      await this.dateTime.wait(250);
    }
  }

  protected resolveShell(user: JobsUser): { bin: string; args: string[] } {
    try {
      const bash = this.runner.lookPath(user.home, "bash");
      return { bin: bash, args: ["-eo", "pipefail", "-c"] };
    } catch {
      return { bin: "/bin/sh", args: ["-e", "-c"] };
    }
  }

  protected async executeSteps(
    job: RunJob,
    spec: CiJobSpec,
    out: RunOutcome,
    ctx: {
      user: JobsUser;
      checkoutDir: string;
      serviceEnv: Record<string, string>;
    },
  ): Promise<void> {
    const { log } = job;
    const realCheckout = realpathSync(ctx.checkoutDir);
    const shell = this.resolveShell(ctx.user);

    const cgroup: JobCgroup | undefined = this.cgroups.create(job.id);
    if (cgroup) {
      log.step(
        `memory cap ${JobCgroups.formatBytes(cgroup.limit)} (runners:memoryMax)`,
      );
    }

    const ciSteps: MachineJobCiStep[] = spec.steps.map((step, index) => ({
      index,
      name: step.name,
      status: "pending",
    }));
    out.ciSteps = ciSteps;

    const baseEnv: Record<string, string> = {
      ...this.runner.env(ctx.user),
      ...spec.env,
      ...spec.secrets,
      ...ctx.serviceEnv,
    };

    try {
      let failed = false;
      for (let i = 0; i < spec.steps.length; i++) {
        const step = spec.steps[i]!;
        const record = ciSteps[i]!;
        if (failed || job.signal.aborted) {
          record.status = "skipped";
          continue;
        }

        const stepCwd = step.cwd
          ? resolve(realCheckout, step.cwd)
          : realCheckout;
        if (
          stepCwd !== realCheckout &&
          !stepCwd.startsWith(`${realCheckout}${sep}`)
        ) {
          throw new AlephaError(
            `step "${step.name}" cwd "${step.cwd}" escapes the checkout directory`,
          );
        }
        if (existsSync(stepCwd)) {
          const realCwd = realpathSync(stepCwd);
          if (
            realCwd !== realCheckout &&
            !realCwd.startsWith(`${realCheckout}${sep}`)
          ) {
            throw new AlephaError(
              `step "${step.name}" cwd "${step.cwd}" resolves outside the checkout directory`,
            );
          }
        }

        const stepEnv: Record<string, string> = {
          ...baseEnv,
          ...step.env,
        };

        const startedMs = this.dateTime.nowMillis();
        record.status = "running";
        record.startedAt = new Date(startedMs).toISOString();
        log.write("stdout", `::group::${i}:${step.name}\n`);

        const res = await this.runStepProcess(
          ctx.user,
          shell,
          step.run,
          stepCwd,
          stepEnv,
          step.timeoutSeconds,
          job.signal,
          cgroup,
          log,
          job.temp,
        );

        const endedMs = this.dateTime.nowMillis();
        const durationMs = Math.max(0, endedMs - startedMs);
        record.endedAt = new Date(endedMs).toISOString();
        record.durationMs = durationMs;
        if (res.code !== null) record.exitCode = res.code;
        log.write(
          "stdout",
          `::endgroup::${i}:${res.code ?? -1}:${durationMs}\n`,
        );

        if (cgroup?.oomKilled()) {
          record.status = "failed";
          out.killedBy = "memory";
          out.exitCode = res.code ?? 137;
          out.error = new AlephaError(
            `the job went over its memory cap of ${JobCgroups.formatBytes(cgroup.limit)} (runners:memoryMax) and the kernel killed it${AgentRunner.oomDetail(cgroup)}; Bay and its other jobs kept running`,
          );
          log.note(out.error.message);
          failed = true;
          continue;
        }

        if (res.timedOut) {
          record.status = "timed_out";
          out.exitCode = res.code ?? 124;
          out.error = new AlephaError(
            `step "${step.name}" timed out after ${step.timeoutSeconds} s`,
          );
          failed = true;
          continue;
        }

        if (job.signal.aborted) {
          record.status =
            job.signal.reason === "timeout" ? "timed_out" : "cancelled";
          out.exitCode = res.code ?? 1;
          failed = true;
          continue;
        }

        if (res.code !== 0) {
          record.status = "failed";
          out.exitCode = res.code ?? 1;
          const tail = res.tail.trim();
          if (tail) out.errorResult = tail.slice(-400);
          failed = true;
          continue;
        }

        record.status = "succeeded";
      }

      if (!failed && !job.signal.aborted) {
        out.exitCode = 0;
      }
    } finally {
      if (cgroup) {
        await cgroup.remove().catch(() => {});
      }
    }
  }

  protected async runStepProcess(
    user: JobsUser,
    shell: { bin: string; args: string[] },
    script: string,
    cwd: string,
    env: Record<string, string>,
    timeoutSeconds: number | undefined,
    signal: AbortSignal,
    cgroup: JobCgroup | undefined,
    log: JobLog,
    temp?: JobTemp,
  ): Promise<{ code: number | null; timedOut: boolean; tail: string }> {
    let child: ChildProcess | undefined;
    let timedOut = false;
    let tail = "";

    const stop = () => {
      this.runner.killGroup(child?.pid, false);
      setTimeout(
        () => this.runner.killGroup(child?.pid, true),
        this.killGraceMillis,
      ).unref?.();
    };

    child = this.runner.spawn(user, shell.bin, [...shell.args, script], {
      cwd,
      env,
      temp,
      ...(cgroup ? { cgroup: cgroup.dir } : {}),
    });

    const sampler = cgroup
      ? setInterval(() => cgroup.sample(), AgentRunner.JOB_MEMORY_SAMPLE_MILLIS)
      : undefined;

    let stepTimer: ReturnType<typeof setTimeout> | undefined;
    if (timeoutSeconds) {
      stepTimer = setTimeout(() => {
        timedOut = true;
        stop();
      }, timeoutSeconds * 1000);
    }

    const onAbort = () => stop();
    if (signal.aborted) onAbort();
    signal.addEventListener("abort", onAbort);

    const onChunk = (text: string) => {
      log.write("stdout", text);
      tail = (tail + text).slice(-1024);
    };
    child.stdout?.setEncoding("utf8").on("data", onChunk);
    child.stderr?.setEncoding("utf8").on("data", onChunk);
    child.stdin?.on("error", () => {});
    child.stdin?.end();

    const code = await new Promise<number | null>((resolveExit, rejectExit) => {
      child!.on("error", rejectExit);
      child!.on("exit", (exit) => resolveExit(exit));
    }).finally(() => {
      clearInterval(sampler);
      clearTimeout(stepTimer);
      signal.removeEventListener("abort", onAbort);
    });

    // Brief drain for any buffered pipe chunks from the exited process.
    await new Promise((r) => setTimeout(r, 20));
    return { code, timedOut, tail };
  }
}
