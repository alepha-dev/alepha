import {
  chownSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import { availableParallelism, freemem, platform } from "node:os";
import { join } from "node:path";

import { AlephaError, $env, $inject, z } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { HttpClient } from "alepha/server";

import { StateStore } from "../config/StateStore.ts";
import { ControlRefusal } from "../control/ControlServer.ts";
import { allocatePort, instanceDir, swapRelease } from "./AppDeployer.ts";
import { loadEnvFile, stackBringsDatabase } from "./appEnv.ts";
import {
  type AppRecord,
  AppStore,
  appKey,
  checkReplicaCount,
  type ReplicaRecord,
  type ReplicaSlot,
  replicaContainer,
  replicaCountOf,
  sqliteRefusal,
  stackProject,
  upstreamPort,
} from "./AppStore.ts";
import {
  candidateName,
  type ContainerSpec,
  containerName,
  DockerClient,
  dockerSocket,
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
/** How long a replica leaving the pool may finish what it serves before it is stopped. */
export const DRAIN_GRACE_MILLIS = 15_000;

/**
 * The memory the kernel could give new processes now: `MemAvailable` on
 * Linux; undefined elsewhere (apps run on Linux only), where the precheck
 * is skipped.
 */
export const availableMemory = (): number | undefined => {
  if (platform() !== "linux") return undefined;
  try {
    const line = readFileSync("/proc/meminfo", "utf8")
      .split("\n")
      .find((l) => l.startsWith("MemAvailable:"));
    const kib = Number(line?.split(/\s+/)[1]);
    return Number.isFinite(kib) ? kib * 1024 : freemem();
  } catch {
    return freemem();
  }
};

/**
 * Blue/green runs 2×N containers at the peak: the N serving, already in
 * memory, and N new ones at their ceiling. Undefined when they fit, else
 * the refusal.
 */
export const memoryRefusal = (
  key: string,
  starting: number,
  ceiling: number,
  available: number | undefined,
): string | undefined => {
  if (available === undefined) return undefined;
  const needed = starting * ceiling;
  if (needed <= available) return undefined;
  const mib = (n: number) => `${Math.round(n / 1024 / 1024)} MiB`;
  return `${key}: starting ${starting} replica(s) at ${mib(ceiling)} each needs ${mib(needed)}, and this machine has ${mib(available)} available: lower the count (bay apps scale), the memory ceiling (bay apps harden --memory), or free memory`;
};
export const RELAX_WRITABLE_ROOTFS = "writable-rootfs";
export const RELAX_CAPABILITIES = "capabilities";
export const RELAXABLE = [RELAX_WRITABLE_ROOTFS, RELAX_CAPABILITIES];

/** The slot a blue/green deploy starts its replicas in: the one not serving. */
export const otherSlot = (slot?: ReplicaSlot): ReplicaSlot =>
  slot === "blue" ? "green" : "blue";

/** One replica as `bay apps status` shows it. */
export interface ReplicaStatus {
  index: number;
  port: number;
  container: string;
  state: string;
  restarts: number;
}

/** The pool's state: what every replica says, "degraded" when some serve and some do not. */
export const poolState = (states: string[]): string => {
  if (!states.length) return "absent";
  if (states.every((s) => s === states[0])) return states[0]!;
  return states.includes("running") ? "degraded" : states[0]!;
};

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
    throw new AlephaError(
      `memory "${raw}": give a size like 768m or 2g, or default`,
    );
  const bytes = Math.round(n * unit);
  if (bytes < 64 * 1024 ** 2 || bytes > 64 * 1024 ** 3)
    throw new AlephaError(`memory "${raw}" is outside 64m..64g`);
  return bytes;
};

/** A pids ceiling: a count from 64 to 32768, or default. */
export const parsePids = (raw: string): number | undefined => {
  const text = raw.trim().toLowerCase();
  if (!text || text === "default") return undefined;
  const n = Number(text);
  if (!Number.isInteger(n) || n < 64 || n > 32768)
    throw new AlephaError(
      `pids "${raw}": give a count from 64 to 32768, or default`,
    );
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
  now: () => number = () => performance.now(),
): Promise<void> => {
  const deadline = now() + timeoutMs;
  for (;;) {
    const problem = await checkHealth(
      port,
      path,
      Math.min(2000, Math.max(250, deadline - now())),
    );
    if (!problem) return;
    if (now() >= deadline)
      throw new AlephaError(
        `not ready within ${timeoutMs / 1000}s: ${problem}`,
      );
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
  protected readonly http = $inject(HttpClient);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly env = $env(
    z.object({
      DOCKER_HOST: z.text().optional(),
    }),
  );
  protected readonly holds = new Map<
    string,
    { count: number; released: Promise<void>; release: () => void }
  >();
  protected readonly watches = new Map<string, AbortController>();
  protected readonly claims = new Map<string, string>();
  /** Loopback ports of replicas the proxy took out of the pool until a probe passes. */
  public readonly ejected = new Set<number>();
  /**
   * Set by the proxy: resolves once nothing it serves goes to `ports`, or
   * the grace is over. A replica leaving the pool waits on it before it stops.
   */
  public drainer?: (ports: number[], graceMillis: number) => Promise<void>;
  public drainGraceMillis = DRAIN_GRACE_MILLIS;
  /** Overridden by specs. */
  public availableMemory: () => number | undefined = availableMemory;
  protected dockerClient?: DockerClient;
  /** Overridden by specs. */
  public readyTimeoutMillis = READY_TIMEOUT_MILLIS;
  public rollbackWindowMillis = ROLLBACK_WINDOW_MILLIS;
  public rollbackIntervalMillis = ROLLBACK_INTERVAL_MILLIS;
  protected root = "";

  public get docker(): DockerClient {
    this.dockerClient ??= new DockerClient(
      dockerSocket(this.env.DOCKER_HOST),
      this.http,
    );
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
        { status: 409 },
        { message: `${key} is busy (${holder}): try again once it is done` },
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

  /**
   * Whether Bay manages the app's database: the SQLite it provisioned, with
   * no DATABASE_URL of the user's (its own, or its stack's) replacing it.
   */
  public managesDatabase(app: AppRecord): boolean {
    if (!app.databasePath) return false;
    if (!app.stack) return true;
    return !stackBringsDatabase(this.root, stackProject(app.stack, app.env));
  }

  /** A count Bay can run the app at: 1..32, and 1 while Bay manages its SQLite. */
  public checkReplicas(app: AppRecord, n: number): void {
    try {
      checkReplicaCount(n);
    } catch (error) {
      throw new ControlRefusal((error as Error).message);
    }
    if (n > 1 && this.managesDatabase(app))
      throw new ControlRefusal(
        { status: 409 },
        { message: sqliteRefusal(appKey(app.name, app.env), n) },
      );
  }

  /** Refuse to start `starting` more containers than memory holds at their ceiling. */
  protected checkMemory(app: AppRecord, starting: number): void {
    const refusal = memoryRefusal(
      appKey(app.name, app.env),
      starting,
      app.memoryBytes || DEFAULT_MEMORY,
      this.availableMemory(),
    );
    if (refusal)
      throw new ControlRefusal({ status: 507 }, { message: refusal });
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

  /**
   * The container one replica runs: the app's own, with `BAY_REPLICA_INDEX`
   * (from 1) and `BAY_REPLICAS` (the count when it started) on top.
   */
  public async containerSpec(
    app: AppRecord,
    hostPort?: number,
    replica: { index: number; count: number } = {
      index: 1,
      count: replicaCountOf(app),
    },
  ): Promise<ContainerSpec> {
    const spec = this.withReplica(
      await this.memberSpec(app, hostPort),
      replica,
    );
    return spec;
  }

  protected withReplica(
    spec: ContainerSpec,
    replica: { index: number; count: number },
  ): ContainerSpec {
    return {
      ...spec,
      env: {
        ...spec.env,
        BAY_REPLICA_INDEX: String(replica.index),
        BAY_REPLICAS: String(replica.count),
      },
    };
  }

  protected async memberSpec(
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
      if (error) throw new AlephaError(error);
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

  /** Whether any of its replicas runs. */
  public async running(app: AppRecord): Promise<boolean> {
    if (app.static) return !app.stopped;
    const states = await Promise.all(
      (app.replicas ?? []).map((r) => this.docker.running(r.container)),
    );
    return states.some(Boolean);
  }

  /** Each replica's container state and how often Docker restarted it. */
  public async replicaStates(app: AppRecord): Promise<ReplicaStatus[]> {
    return Promise.all(
      (app.replicas ?? []).map(async (r) => ({
        index: r.index,
        port: r.port,
        container: r.container,
        state: await this.docker.state(r.container).catch(() => "unknown"),
        restarts: await this.docker.restartCount(r.container).catch(() => 0),
      })),
    );
  }

  /** The pool's state: "running", "degraded", "exited", ... or "absent" with no replica. */
  public async poolStateOf(app: AppRecord): Promise<string> {
    return poolState((await this.replicaStates(app)).map((r) => r.state));
  }

  /**
   * Ports for `count` replicas in `slot`: a replica keeping its index and
   * name keeps its port, any other gets a free one.
   */
  protected async allocate(
    app: AppRecord,
    slot: ReplicaSlot,
    indexes: number[],
    keep: ReplicaRecord[] = [],
  ): Promise<ReplicaRecord[]> {
    const key = appKey(app.name, app.env);
    const used = this.store.usedPorts();
    const out: ReplicaRecord[] = [];
    for (const index of indexes) {
      const container = replicaContainer(key, slot, index);
      const kept = keep.find(
        (r) => r.index === index && r.container === container,
      );
      const port = kept?.port ?? (await allocatePort(used));
      used.add(port);
      out.push({ index, port, container });
    }
    return out;
  }

  /** Create each replica's container, then wait until every one is ready. */
  protected async launch(
    app: AppRecord,
    replicas: ReplicaRecord[],
    count: number,
  ): Promise<ContainerSpec | undefined> {
    let spec: ContainerSpec | undefined;
    // Every create settles before a failure is thrown: a caller removes the
    // replicas it launched, and a create still in flight would otherwise
    // leave a container running on a port the store no longer lists.
    const created = await Promise.allSettled(
      replicas.map(async (r) => {
        const s = await this.containerSpec(app, r.port, {
          index: r.index,
          count,
        });
        spec ??= s;
        await this.docker.create(r.container, s);
      }),
    );
    const failed = created.find((c) => c.status === "rejected");
    if (failed) throw (failed as PromiseRejectedResult).reason;
    await Promise.all(
      replicas.map(async (r) => {
        try {
          await this.waitReady(app, r.container, r.port);
        } catch (error) {
          throw new AlephaError(
            `replica #${r.index}: ${(error as Error).message}`,
          );
        }
      }),
    );
    return spec;
  }

  /** Out of the pool already: let what they serve finish, then stop and remove them. */
  protected async retire(replicas: ReplicaRecord[]): Promise<void> {
    if (!replicas.length) return;
    await this.drainer?.(
      replicas.map((r) => r.port),
      this.drainGraceMillis,
    );
    for (const r of replicas) this.ejected.delete(r.port);
    await Promise.all(
      replicas.map(async (r) => {
        await this.docker.stop(r.container, STOP_GRACE_SECONDS);
        await this.docker.removeContainer(r.container);
      }),
    );
  }

  /** One replica again, alone, under its own name and port: its siblings keep serving. */
  public async startReplica(
    app: AppRecord,
    replica: ReplicaRecord,
  ): Promise<void> {
    await this.launch(app, [replica], replicaCountOf(app));
  }

  /**
   * Start the instance's replicas on its current release, each published
   * on its own loopback port, and wait until every one is ready.
   */
  public async start(app: AppRecord): Promise<void> {
    const key = appKey(app.name, app.env);
    if (app.static) {
      await this.store.patch(key, (a) => {
        a.stopped = false;
      });
      return;
    }
    const count = replicaCountOf(app);
    const old = app.replicas ?? [];
    const slot = app.slot ?? "blue";
    const indexes = Array.from({ length: count }, (_, i) => i + 1);
    // The first replica keeps the port the app always had: a record from
    // before replicas published its container there.
    const keep = old.length
      ? old
      : [
          {
            index: 1,
            port: app.port,
            container: replicaContainer(key, slot, 1),
          },
        ];
    // A record from before replicas and host ports names no container: the
    // one it ran under the old name holds the port the first replica takes.
    if (!old.length)
      await this.docker.removeContainer(containerName(key)).catch(() => {});
    const replicas = await this.allocate(app, slot, indexes, keep);
    const names = new Set(replicas.map((r) => r.container));
    await this.retire(old.filter((r) => !names.has(r.container)));
    let spec: ContainerSpec | undefined;
    try {
      await this.store.patch(key, (a) => {
        a.replicas = replicas;
        a.slot = slot;
        a.hostPort = replicas[0]!.port;
        a.stopped = false;
      });
      spec = await this.launch(app, replicas, count);
    } catch (error) {
      throw new AlephaError(
        `${key} did not become ready: ${(error as Error).message}`,
      );
    } finally {
      if (spec)
        await this.store.patch(key, (a) => {
          a.image = spec!.image;
        });
    }
  }

  /**
   * Swap the running replicas for fresh ones with no gap: all `count` start
   * in the other slot beside the live ones, each on a free port, and only
   * once every one is ready does the store point the pool at them (what the
   * proxy dials), in one write. The old ones then drain and go. A candidate
   * that never becomes ready discards them all, and the live pool never
   * noticed.
   */
  public async replace(
    app: AppRecord,
    count = replicaCountOf(app),
  ): Promise<void> {
    const key = appKey(app.name, app.env);
    // Only a pool that grows is held to the memory check: a deploy, a
    // restart or a rollback at the count it already runs never was, and
    // the watchdog's rollback must not be refused when memory is tight.
    const running = (this.store.get(key)?.replicas ?? app.replicas ?? [])
      .length;
    if (count > Math.max(1, running)) this.checkMemory(app, count);
    const slot = otherSlot(app.slot);
    const indexes = Array.from({ length: count }, (_, i) => i + 1);
    const candidates = await this.allocate(app, slot, indexes);
    let spec: ContainerSpec | undefined;
    try {
      spec = await this.launch(app, candidates, count);
    } catch (error) {
      await Promise.all(
        candidates.map((r) =>
          this.docker.removeContainer(r.container).catch(() => {}),
        ),
      );
      throw new AlephaError(
        `${key} never became ready (the previous container is still serving): ${(error as Error).message}`,
      );
    }
    const old = this.store.get(key)?.replicas ?? app.replicas ?? [];
    await this.store.patch(key, (a) => {
      a.replicas = candidates;
      a.slot = slot;
      a.replicaCount = count;
      a.hostPort = candidates[0]!.port;
      if (spec) a.image = spec.image;
      a.stopped = false;
    });
    await this.retire(old);
    await this.docker.removeContainer(candidateName(key)).catch(() => {});
    this.log.info("App ready", {
      app: key,
      replicas: count,
      ports: candidates.map((r) => r.port),
    });
  }

  /**
   * Run the app at `n` replicas. Up: the new ones start in the serving slot
   * and join the pool once each is ready. Down: the highest indexes leave
   * the pool first, then drain and stop. The count is kept, so the next
   * deploy runs at it unless its manifest or compose file says otherwise.
   * An app not running only records the count.
   */
  public async scale(
    app: AppRecord,
    n: number,
  ): Promise<{ from: number; to: number; applied: boolean }> {
    const key = appKey(app.name, app.env);
    if (app.static)
      throw new ControlRefusal(
        { status: 409 },
        {
          message: `${key} is a static site: there is no process to replicate`,
        },
      );
    this.checkReplicas(app, n);
    const from = app.replicas?.length || replicaCountOf(app);
    if (app.stopped || !app.replicas?.length || !(await this.running(app))) {
      await this.store.patch(key, (a) => {
        a.replicaCount = n;
      });
      return { from, to: n, applied: false };
    }
    const current = [...app.replicas].sort((a, b) => a.index - b.index);
    if (n > current.length) {
      const slot = app.slot ?? "blue";
      const top = Math.max(...current.map((r) => r.index));
      const indexes = Array.from(
        { length: n - current.length },
        (_, i) => top + i + 1,
      );
      this.checkMemory(app, indexes.length);
      const added = await this.allocate(app, slot, indexes);
      try {
        await this.launch(app, added, n);
      } catch (error) {
        await Promise.all(
          added.map((r) =>
            this.docker.removeContainer(r.container).catch(() => {}),
          ),
        );
        throw new AlephaError(
          `${key} stays at ${current.length}: ${(error as Error).message}`,
        );
      }
      await this.store.patch(key, (a) => {
        a.replicas = [...current, ...added];
        a.slot = slot;
        a.replicaCount = n;
      });
    } else {
      const kept = current.slice(0, n);
      const dropped = current.slice(n);
      await this.store.patch(key, (a) => {
        a.replicas = kept;
        a.replicaCount = n;
        a.hostPort = kept[0]!.port;
      });
      await this.retire(dropped);
    }
    this.log.info("App scaled", { app: key, from, to: n });
    return { from, to: n, applied: true };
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
      await Promise.all(
        (app.replicas ?? []).map((r) =>
          this.docker.park(r.container, STOP_GRACE_SECONDS),
        ),
      );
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
      await this.retire(app.replicas ?? []);
      await this.docker.removeContainer(containerName(key)).catch(() => {});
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
      throw new AlephaError(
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
      throw new AlephaError(
        `${release} is current again but did not start: ${(error as Error).message}`,
      );
    }
  }

  protected cancelWatch(key: string): void {
    this.watches.get(key)?.abort();
    this.watches.delete(key);
  }

  /** Abort every active rollback watch so daemon stop returns immediately. */
  public cancelAllWatches(): void {
    for (const controller of this.watches.values()) controller.abort();
    this.watches.clear();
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
      const until = this.dateTime.nowMillis() + this.rollbackWindowMillis;
      let failures = 0;
      let reason = "";
      while (this.dateTime.nowMillis() < until && !signal.aborted) {
        await this.dateTime.wait(this.rollbackIntervalMillis, { signal });
        if (signal.aborted) break;
        const current = this.store.get(key);
        try {
          // Every replica of the pool: one crash-looping fails the release.
          const problems = await Promise.all(
            (current?.replicas?.length
              ? current.replicas
              : [{ index: 1, port: 0 }]
            ).map(async (r) => {
              const problem = await checkHealth(r.port, app.healthPath);
              return problem ? `replica #${r.index}: ${problem}` : undefined;
            }),
          );
          const problem = problems.find(Boolean);
          if (problem) throw new AlephaError(problem);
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
