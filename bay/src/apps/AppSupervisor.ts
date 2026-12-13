import {
  chownSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
} from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";

import { $inject } from "alepha";
import { $logger } from "alepha/logger";

import { StateStore } from "../config/StateStore.ts";
import { ControlRefusal } from "../control/ControlServer.ts";
import { allocatePort, instanceDir, swapRelease } from "./AppDeployer.ts";
import { loadEnvFile } from "./appEnv.ts";
import {
  type AppRecord,
  AppStore,
  appKey,
  stackProject,
  upstreamPort,
} from "./AppStore.ts";
import {
  candidateName,
  type ContainerSpec,
  containerName,
  DockerClient,
} from "./DockerClient.ts";
import { selectRuntime } from "./runtimeImages.ts";

export const RELEASE_MOUNT = "/app";
export const STOP_GRACE_SECONDS = 30;
export const READY_TIMEOUT_MILLIS = 60_000;
export const DEFAULT_MEMORY = 512 * 1024 * 1024;
export const DEFAULT_PIDS = 256;
export const ROLLBACK_WINDOW_MILLIS = 2 * 60_000;
export const ROLLBACK_INTERVAL_MILLIS = 10_000;
export const ROLLBACK_THRESHOLD = 3;
export const RELAX_WRITABLE_ROOTFS = "writable-rootfs";
export const RELAX_CAPABILITIES = "capabilities";
export const RELAXABLE = [RELAX_WRITABLE_ROOTFS, RELAX_CAPABILITIES];

/** No app takes more than half the machine, and never less than one core. */
export const nanoCpusFor = (cores: number): number =>
  Math.max(100, cores * 50) * 1e7;

/** A size like Docker's flags take: 768m, 2g; bounded to 64m..64g. */
export const parseMemory = (raw: string): number | undefined => {
  const text = raw.trim().toLowerCase();
  if (!text || text === "default") return undefined;
  const unit = { k: 1024, m: 1024 ** 2, g: 1024 ** 3 }[text.at(-1)!];
  const n = Number(text.slice(0, -1));
  if (!unit || !Number.isFinite(n) || n <= 0)
    throw new Error(`memory "${raw}": give a size like 768m or 2g, or default`);
  const bytes = Math.round(n * unit);
  if (bytes < 64 * 1024 ** 2 || bytes > 64 * 1024 ** 3)
    throw new Error(`memory "${raw}" is outside 64m..64g`);
  return bytes;
};

/** A pids ceiling: a count from 64 to 32768, or default. */
export const parsePids = (raw: string): number | undefined => {
  const text = raw.trim().toLowerCase();
  if (!text || text === "default") return undefined;
  const n = Number(text);
  if (!Number.isInteger(n) || n < 64 || n > 32768)
    throw new Error(`pids "${raw}": give a count from 64 to 32768, or default`);
  return n;
};

/**
 * One look at an app: `GET /health` (or the app's own path) on its loopback
 * port. A process that accepts a connection is not one that is ready (an
 * Alepha app binds before its migrations run), and Docker's port proxy
 * accepts a connection even when nothing listens inside, so a bare TCP dial
 * proves nothing. Ready is an HTTP answer that is not a 5xx and does not
 * say `ready: false`; a 404 is an app without the route, serving.
 */
/**
 * What a stack's app service runs with: the stack's variables, overlaid by
 * the app's own, which carry Bay's keys. One exception: a stack DATABASE_URL
 * that is not SQLite replaces the SQLite one Bay provisioned: the stack
 * brings its own database.
 */
export const stackAppEnv = (
  stackVars: Record<string, string>,
  appEnv: Record<string, string>,
): Record<string, string> => {
  const out = { ...stackVars };
  for (const [k, v] of Object.entries(appEnv)) {
    if (
      k === "DATABASE_URL" &&
      v.startsWith("sqlite://") &&
      stackVars[k] &&
      !stackVars[k]!.startsWith("sqlite://")
    )
      continue;
    out[k] = v;
  }
  return out;
};

export const checkHealth = async (
  port: number,
  path = "/health",
  timeoutMs = 2000,
): Promise<string | undefined> => {
  try {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "manual",
    });
    const text = await response.text().catch(() => "");
    if (response.status >= 500) return `${path} answered ${response.status}`;
    if (response.status === 404) return undefined;
    try {
      const body = JSON.parse(text) as { ready?: unknown };
      if (body && typeof body === "object" && body.ready === false)
        return "the app reports ready=false";
    } catch {}
    return undefined;
  } catch (error) {
    const cause = (error as Error & { code?: string }).code;
    return `nothing answered on 127.0.0.1:${port}${cause ? ` (${cause})` : `: ${(error as Error).message}`}`;
  }
};

/** Until the app is ready, or the deadline: the last reason on failure. */
export const waitHealthy = async (
  port: number,
  path: string | undefined,
  timeoutMs: number,
): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const problem = await checkHealth(
      port,
      path,
      Math.min(2000, Math.max(250, deadline - Date.now())),
    );
    if (!problem) return;
    if (Date.now() >= deadline)
      throw new Error(`not ready within ${timeoutMs / 1000}s: ${problem}`);
    await Bun.sleep(200);
  }
};

/**
 * Runs app instances as Docker containers, one per instance. A release is
 * mounted read-only at /app (resolved through `current` first, so a later
 * deploy never moves code under a running process); each writable folder
 * at its own path, so the paths in `.env` hold inside and out. The app
 * listens on 0.0.0.0 inside, published on the host's loopback only.
 */
export class AppSupervisor {
  protected readonly log = $logger();
  protected readonly store = $inject(AppStore);
  protected readonly state = $inject(StateStore);
  protected readonly holds = new Map<
    string,
    { count: number; released: Promise<void>; release: () => void }
  >();
  protected readonly watches = new Map<string, AbortController>();
  protected readonly claims = new Map<string, string>();
  protected dockerClient?: DockerClient;
  /** Overridden by specs. */
  public readyTimeoutMillis = READY_TIMEOUT_MILLIS;
  public rollbackWindowMillis = ROLLBACK_WINDOW_MILLIS;
  public rollbackIntervalMillis = ROLLBACK_INTERVAL_MILLIS;
  protected root = "";

  public get docker(): DockerClient {
    this.dockerClient ??= new DockerClient();
    return this.dockerClient;
  }

  public use(root: string, docker?: DockerClient): void {
    this.root = root;
    if (docker) this.dockerClient = docker;
  }

  public instance(app: AppRecord): string {
    return instanceDir(this.root, app.name, app.env);
  }

  /** Requests to this app wait while it is held: a stop-start, or the switch of a blue/green. */
  /**
   * One operation per app at a time (a deploy, a restore, a stop): a
   * second one is refused, naming the first, rather than queued.
   */
  public claim(key: string, what: string): () => void {
    const holder = this.claims.get(key);
    if (holder)
      throw new ControlRefusal(
        `${key} is busy (${holder}): try again once it is done`,
        409,
      );
    this.claims.set(key, what);
    return () => this.claims.delete(key);
  }

  public hold(key: string): () => void {
    let entry = this.holds.get(key);
    if (!entry) {
      let release!: () => void;
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      entry = { count: 0, released, release };
      this.holds.set(key, entry);
    }
    entry.count++;
    let done = false;
    return () => {
      if (done) return;
      done = true;
      const current = this.holds.get(key);
      if (!current) return;
      current.count--;
      if (current.count <= 0) {
        this.holds.delete(key);
        current.release();
      }
    };
  }

  /** Whether Bay is switching the app on purpose: a refused connection is then retried, not a 502. */
  public held(key: string): boolean {
    return this.holds.has(key);
  }

  /** Resolves once the app is not held; at once when it is not. */
  public whenServing(key: string): Promise<void> {
    return this.holds.get(key)?.released ?? Promise.resolve();
  }

  public runtimeRef(app: AppRecord): { ref: string; warning?: string } {
    if (app.runtime === "image") return { ref: app.image! };
    if (app.runtimeImage) return { ref: app.runtimeImage };
    const locks = (this.state.current.runtimes?.locks ?? {}) as Record<
      string,
      string
    >;
    const selection = selectRuntime(app.runtime, app.runtimeVersion, locks);
    return { ref: selection.ref, warning: selection.warning };
  }

  /** The uid:gid the container runs as: the app's own when Bay is root, Bay's otherwise. */
  protected async user(app: AppRecord, writable: string[]): Promise<string> {
    if (process.getuid?.() !== 0)
      return `${process.getuid?.() ?? 0}:${process.getgid?.() ?? 0}`;
    const uid = await this.store.ensureUid(appKey(app.name, app.env));
    for (const dir of writable) {
      mkdirSync(dir, { recursive: true, mode: 0o755 });
      const walk = (path: string) => {
        chownSync(path, uid, uid);
        if (lstatSync(path).isDirectory())
          for (const entry of readdirSync(path)) walk(join(path, entry));
      };
      walk(dir);
    }
    return `${uid}:${uid}`;
  }

  public async containerSpec(
    app: AppRecord,
    hostPort?: number,
  ): Promise<ContainerSpec> {
    const spec = await this.ownSpec(app, hostPort);
    if (!app.stack || !app.service) return spec;
    // A stack's app service: on the stack's network under its service name,
    // with the stack's variables beneath its own (Bay's keys win, then the
    // app's, then the stack's), so its compose neighbours reach it and it
    // reaches them.
    const project = stackProject(app.stack, app.env);
    const vars = loadEnvFile(join(this.root, "stacks", project, ".env"));
    return {
      ...spec,
      env: stackAppEnv(vars, spec.env),
      network: `${project}_default`,
      networkAliases: [app.service],
    };
  }

  protected async ownSpec(
    app: AppRecord,
    hostPort?: number,
  ): Promise<ContainerSpec> {
    const instance = this.instance(app);
    if (app.runtime === "image") {
      // Run as its image defines it (command, directory, user, its own
      // port), with only its .env added and no host path. The limits hold.
      return {
        key: appKey(app.name, app.env),
        image: app.image!,
        env: loadEnvFile(join(instance, ".env")),
        mounts: [],
        port: app.containerPort,
        hostPort: hostPort ?? upstreamPort(app),
        memoryBytes: app.memoryBytes || DEFAULT_MEMORY,
        pidsLimit: app.pidsLimit || DEFAULT_PIDS,
        nanoCpus: nanoCpusFor(availableParallelism()),
        stopGraceSeconds: STOP_GRACE_SECONDS,
      };
    }
    const release = realpathSync(join(instance, "current"));
    const writable = ["data", "storage", "scratch"].map((d) =>
      join(instance, d),
    );
    const env = loadEnvFile(join(instance, ".env"));
    env.SERVER_HOST = "0.0.0.0";
    const { ref } = this.runtimeRef(app);
    const relaxed = new Set(app.relaxed ?? []);
    return {
      key: appKey(app.name, app.env),
      image: ref,
      cmd: [app.runtime, app.entry!],
      env,
      workDir: RELEASE_MOUNT,
      mounts: [
        { source: release, target: RELEASE_MOUNT, readOnly: true },
        ...writable
          .filter((d) => existsSync(d))
          .map((d) => ({ source: d, target: d })),
      ],
      port: app.port,
      hostPort: hostPort ?? upstreamPort(app),
      memoryBytes: app.memoryBytes || DEFAULT_MEMORY,
      pidsLimit: app.pidsLimit || DEFAULT_PIDS,
      nanoCpus: nanoCpusFor(availableParallelism()),
      user: await this.user(app, writable),
      readOnlyRootfs: !relaxed.has(RELAX_WRITABLE_ROOTFS),
      dropCapabilities: !relaxed.has(RELAX_CAPABILITIES),
      stopGraceSeconds: STOP_GRACE_SECONDS,
    };
  }

  /** Pull the image an instance will start on, while its current process still serves. */
  public async prepareRuntime(app: AppRecord): Promise<void> {
    if (app.static) return;
    await this.docker.ensureImage(this.runtimeRef(app).ref);
  }

  /**
   * An archive app is an Alepha app: its /health (or its own path). An
   * image app may be anything: the path its deploy declared, else the
   * image's own HEALTHCHECK, else any HTTP answer on `/`. What proved it is
   * recorded, so a status never claims more than was checked.
   */
  protected async waitReady(
    app: AppRecord,
    name: string,
    port: number,
  ): Promise<void> {
    if (app.runtime !== "image" || app.healthPath) {
      await waitHealthy(port, app.healthPath, this.readyTimeoutMillis);
      if (app.runtime === "image")
        await this.noteCheck(app, `path ${app.healthPath}`);
      return;
    }
    const { declared, error } = await this.docker.waitHealthy(
      name,
      this.readyTimeoutMillis,
    );
    if (declared) {
      if (error) throw new Error(error);
      await this.noteCheck(app, "image healthcheck");
      return;
    }
    await waitHealthy(port, "/", this.readyTimeoutMillis);
    await this.noteCheck(app, "http");
  }

  protected async noteCheck(app: AppRecord, check: string): Promise<void> {
    const key = appKey(app.name, app.env);
    if (!this.store.get(key)) return;
    await this.store.patch(key, (a) => {
      a.healthCheck = check;
    });
  }

  public async running(app: AppRecord): Promise<boolean> {
    if (app.static) return !app.stopped;
    return this.docker.running(containerName(appKey(app.name, app.env)));
  }

  /** Start the instance on its current release, published on its own port, and wait until it is ready. */
  public async start(app: AppRecord): Promise<void> {
    const key = appKey(app.name, app.env);
    if (app.static) {
      await this.store.patch(key, (a) => {
        a.stopped = false;
      });
      return;
    }
    const spec = await this.containerSpec(app, app.port);
    const name = containerName(key);
    await this.docker.stop(name, STOP_GRACE_SECONDS);
    await this.docker.create(name, spec);
    await this.store.patch(key, (a) => {
      a.hostPort = app.port;
      a.image = spec.image;
      a.stopped = false;
    });
    try {
      await this.waitReady(app, name, app.port);
    } catch (error) {
      throw new Error(
        `${key} did not become ready: ${(error as Error).message}`,
      );
    }
  }

  /**
   * Swap the running container for a fresh one with no gap: the next one
   * starts beside the live one on a free host port, and only once it is
   * ready are requests held, the store pointed at its port (what the proxy
   * dials), and the old one drained and removed. A candidate that never
   * becomes ready is discarded, and the live one never noticed.
   */
  public async replace(app: AppRecord): Promise<void> {
    const key = appKey(app.name, app.env);
    const candidatePort = await allocatePort(this.store.usedPorts());
    const spec = await this.containerSpec(app, candidatePort);
    const candidate = candidateName(key);
    try {
      await this.docker.create(candidate, spec);
      await this.waitReady(app, candidate, candidatePort);
    } catch (error) {
      await this.docker.removeContainer(candidate).catch(() => {});
      throw new Error(
        `${key} never became ready (the previous container is still serving): ${(error as Error).message}`,
      );
    }
    const release = this.hold(key);
    try {
      await this.store.patch(key, (a) => {
        a.hostPort = candidatePort;
        a.image = spec.image;
        a.stopped = false;
      });
      const name = containerName(key);
      await this.docker.stop(name, STOP_GRACE_SECONDS);
      await this.docker.removeContainer(name);
      await this.docker.rename(candidate, name);
    } finally {
      release();
    }
    this.log.info("App ready", { app: key, port: candidatePort });
  }

  /** Back up on its current release: blue/green when it serves, else a plain start. */
  public async restart(app: AppRecord): Promise<void> {
    if (app.static) return this.start(app);
    await this.prepareRuntime(app);
    if (await this.running(app)) return this.replace(app);
    return this.start(app);
  }

  /** Out of service, durably: the restart policy is off, a reboot leaves it down. */
  public async stop(app: AppRecord): Promise<void> {
    const key = appKey(app.name, app.env);
    this.cancelWatch(key);
    if (!app.static)
      await this.docker.park(containerName(key), STOP_GRACE_SECONDS);
    await this.store.patch(key, (a) => {
      a.stopped = true;
    });
  }

  /** Its containers go; its data, `.env` and releases stay, so a deploy brings it back. */
  public async remove(app: AppRecord): Promise<void> {
    const key = appKey(app.name, app.env);
    this.cancelWatch(key);
    await this.docker.removeContainer(candidateName(key)).catch(() => {});
    if (!app.static) {
      await this.docker.stop(containerName(key), STOP_GRACE_SECONDS);
      await this.docker.removeContainer(containerName(key));
    }
    await this.store.remove(key);
  }

  /**
   * Put an app back on `release`: on disk, in the store, and running, in
   * that order, so a failure leaves it pointing wholly at one release.
   */
  public async rollbackTo(app: AppRecord, release: string): Promise<void> {
    const key = appKey(app.name, app.env);
    try {
      swapRelease(this.instance(app), release);
    } catch (error) {
      throw new Error(
        `could not point current at ${release}, the app is still on ${app.release}: ${(error as Error).message}`,
      );
    }
    const back = await this.store.patch(key, (a) => {
      a.release = release;
    });
    try {
      if (await this.running(back)) await this.replace(back);
      else await this.start(back);
    } catch (error) {
      throw new Error(
        `${release} is current again but did not start: ${(error as Error).message}`,
      );
    }
  }

  protected cancelWatch(key: string): void {
    this.watches.get(key)?.abort();
    this.watches.delete(key);
  }

  /**
   * Undo a release that fails in its first two minutes: probe it every ten
   * seconds, and after three failures in a row put it back on the release
   * that was serving before. Code only: migrations stay applied, which is
   * why the window is short. A newer deploy, a stop or a remove cancels it.
   */
  public watchAndRollback(
    app: AppRecord,
    previous: string,
  ): Promise<"held" | "rolled-back" | "cancelled" | "failed"> {
    const key = appKey(app.name, app.env);
    this.cancelWatch(key);
    if (app.static) return Promise.resolve("held");
    const controller = new AbortController();
    this.watches.set(key, controller);
    const signal = controller.signal;
    return (async () => {
      const until = Date.now() + this.rollbackWindowMillis;
      let failures = 0;
      let reason = "";
      while (Date.now() < until && !signal.aborted) {
        await Bun.sleep(this.rollbackIntervalMillis);
        if (signal.aborted) break;
        const current = this.store.get(key);
        try {
          const problem = await checkHealth(
            current ? upstreamPort(current) : 0,
            app.healthPath,
          );
          if (problem) throw new Error(problem);
          failures = 0;
        } catch (error) {
          failures++;
          reason = (error as Error).message;
          if (failures >= ROLLBACK_THRESHOLD) break;
        }
      }
      if (this.watches.get(key) === controller) this.watches.delete(key);
      if (signal.aborted) return "cancelled";
      if (failures < ROLLBACK_THRESHOLD) {
        this.log.info("Release held up", { app: key, release: app.release });
        return "held";
      }
      // A deploy, restart or removal under way owns the app: it supersedes
      // this release, and a rollback beside it would race its swap.
      let release: () => void;
      try {
        release = this.claim(key, "rollback");
      } catch {
        return "cancelled";
      }
      const current = this.store.get(key);
      if (!current || current.release !== app.release || current.stopped) {
        release();
        return "cancelled";
      }
      this.log.error("Release failed its health window, rolling back", {
        app: key,
        bad: app.release,
        to: previous,
        reason,
      });
      try {
        await this.rollbackTo(current, previous);
        this.log.warn("Rolled back", { app: key, now: previous });
        return "rolled-back";
      } catch (error) {
        this.log.error("ROLLBACK FAILED, the app is down", { app: key, error });
        return "failed";
      } finally {
        release();
      }
    })();
  }
}
