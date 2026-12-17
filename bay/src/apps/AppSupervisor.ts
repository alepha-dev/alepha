import { AlephaError, $env, $inject, z } from "alepha";
import { $logger } from "alepha/logger";
import { HttpClient } from "alepha/server";

import { ControlRefusal } from "../control/ControlServer.ts";
import { AppDeployer } from "./AppDeployer.ts";
import {
  type AppRecord,
  AppStore,
  type ReplicaRecord,
  type ReplicaSlot,
} from "./AppStore.ts";
import { ContainerSpecBuilder } from "./ContainerSpecBuilder.ts";
import { type ContainerSpec, DockerClient } from "./DockerClient.ts";
import { ReplicaHealth } from "./ReplicaHealth.ts";
import { type RollbackTarget, RollbackWatchdog } from "./RollbackWatchdog.ts";

/** One replica as `bay apps status` shows it. */
export interface ReplicaStatus {
  index: number;
  port: number;
  container: string;
  state: string;
  restarts: number;
}

/**
 * Runs app instances as Docker containers, one per instance. A release is
 * mounted read-only at /app (resolved through `current` first, so a later
 * deploy never moves code under a running process); each writable folder
 * at its own path, so the paths in `.env` hold inside and out. The app
 * listens on 0.0.0.0 inside, published on the host's loopback only.
 */
export class AppSupervisor {
  public static readonly READY_TIMEOUT_MILLIS = 60_000;
  /** How long a replica leaving the pool may finish what it serves before it is stopped. */
  public static readonly DRAIN_GRACE_MILLIS = 15_000;

  protected readonly log = $logger();
  protected readonly store = $inject(AppStore);
  protected readonly http = $inject(HttpClient);
  protected readonly replicaHealth = $inject(ReplicaHealth);
  protected readonly specs = $inject(ContainerSpecBuilder);
  protected readonly watchdog = $inject(RollbackWatchdog);
  protected readonly env = $env(
    z.object({
      DOCKER_HOST: z.text().optional(),
    }),
  );
  protected readonly holds = new Map<
    string,
    { count: number; released: Promise<void>; release: () => void }
  >();
  protected readonly claims = new Map<string, string>();
  public drainGraceMillis = AppSupervisor.DRAIN_GRACE_MILLIS;
  /** Overridden by specs. */
  public availableMemory: () => number | undefined = () =>
    ContainerSpecBuilder.availableMemory();
  protected dockerClient?: DockerClient;
  /** Overridden by specs. */
  public readyTimeoutMillis = AppSupervisor.READY_TIMEOUT_MILLIS;
  public rollbackWindowMillis = RollbackWatchdog.WINDOW_MILLIS;
  public rollbackIntervalMillis = RollbackWatchdog.INTERVAL_MILLIS;
  protected root = "";

  public get docker(): DockerClient {
    this.dockerClient ??= new DockerClient(
      DockerClient.dockerSocket(this.env.DOCKER_HOST),
      this.http,
    );
    return this.dockerClient;
  }

  public use(root: string, docker?: DockerClient): void {
    this.root = root;
    if (docker) this.dockerClient = docker;
  }

  public instance(app: AppRecord): string {
    return AppDeployer.instanceDir(this.root, app.name, app.env);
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
    return this.specs.runtimeRef(app);
  }

  /**
   * Whether Bay manages the app's database: the SQLite it provisioned, with
   * no DATABASE_URL of the user's (its own, or its stack's) replacing it.
   */
  public managesDatabase(app: AppRecord): boolean {
    return this.specs.managesDatabase(this.root, app);
  }

  /** A count Bay can run the app at: 1..32, and 1 while Bay manages its SQLite. */
  public checkReplicas(app: AppRecord, n: number): void {
    this.specs.checkReplicas(this.root, app, n);
  }

  /** Refuse to start `starting` more containers than memory holds at their ceiling. */
  protected checkMemory(app: AppRecord, starting: number): void {
    this.specs.checkMemory(app, starting, this.availableMemory());
  }

  /**
   * The container one replica runs: the app's own, with `BAY_REPLICA_INDEX`
   * (from 1) and `BAY_REPLICAS` (the count when it started) on top.
   */
  public containerSpec(
    app: AppRecord,
    hostPort?: number,
    replica: { index: number; count: number } = {
      index: 1,
      count: AppStore.replicaCountOf(app),
    },
  ): Promise<ContainerSpec> {
    return this.specs.build(this.root, app, hostPort, replica);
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
      await ContainerSpecBuilder.waitHealthy(
        port,
        app.healthPath,
        this.readyTimeoutMillis,
      );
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
    await ContainerSpecBuilder.waitHealthy(port, "/", this.readyTimeoutMillis);
    await this.noteCheck(app, "http");
  }

  protected async noteCheck(app: AppRecord, check: string): Promise<void> {
    const key = AppStore.appKey(app.name, app.env);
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
    return ContainerSpecBuilder.poolState(
      (await this.replicaStates(app)).map((r) => r.state),
    );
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
    const key = AppStore.appKey(app.name, app.env);
    const used = this.store.usedPorts();
    const out: ReplicaRecord[] = [];
    for (const index of indexes) {
      const container = AppStore.replicaContainer(key, slot, index);
      const kept = keep.find(
        (r) => r.index === index && r.container === container,
      );
      const port = kept?.port ?? (await AppDeployer.allocatePort(used));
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
    await this.replicaHealth.drain(
      replicas.map((r) => r.port),
      this.drainGraceMillis,
    );
    this.replicaHealth.clearPorts(replicas.map((r) => r.port));
    await Promise.all(
      replicas.map(async (r) => {
        await this.docker.stop(
          r.container,
          ContainerSpecBuilder.STOP_GRACE_SECONDS,
        );
        await this.docker.removeContainer(r.container);
      }),
    );
  }

  /** One replica again, alone, under its own name and port: its siblings keep serving. */
  public async startReplica(
    app: AppRecord,
    replica: ReplicaRecord,
  ): Promise<void> {
    await this.launch(app, [replica], AppStore.replicaCountOf(app));
  }

  /**
   * Start the instance's replicas on its current release, each published
   * on its own loopback port, and wait until every one is ready.
   */
  public async start(app: AppRecord): Promise<void> {
    const key = AppStore.appKey(app.name, app.env);
    if (app.static) {
      await this.store.patch(key, (a) => {
        a.stopped = false;
      });
      return;
    }
    const count = AppStore.replicaCountOf(app);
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
            container: AppStore.replicaContainer(key, slot, 1),
          },
        ];
    // A record from before replicas and host ports names no container: the
    // one it ran under the old name holds the port the first replica takes.
    if (!old.length)
      await this.docker
        .removeContainer(DockerClient.containerName(key))
        .catch(() => {});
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
    count = AppStore.replicaCountOf(app),
  ): Promise<void> {
    const key = AppStore.appKey(app.name, app.env);
    // Only a pool that grows is held to the memory check: a deploy, a
    // restart or a rollback at the count it already runs never was, and
    // the watchdog's rollback must not be refused when memory is tight.
    const running = (this.store.get(key)?.replicas ?? app.replicas ?? [])
      .length;
    if (count > Math.max(1, running)) this.checkMemory(app, count);
    const slot = ContainerSpecBuilder.otherSlot(app.slot);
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
    await this.docker
      .removeContainer(DockerClient.candidateName(key))
      .catch(() => {});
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
    const key = AppStore.appKey(app.name, app.env);
    if (app.static)
      throw new ControlRefusal(
        { status: 409 },
        {
          message: `${key} is a static site: there is no process to replicate`,
        },
      );
    this.checkReplicas(app, n);
    const from = app.replicas?.length || AppStore.replicaCountOf(app);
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
    const key = AppStore.appKey(app.name, app.env);
    this.cancelWatch(key);
    if (!app.static)
      await Promise.all(
        (app.replicas ?? []).map((r) =>
          this.docker.park(
            r.container,
            ContainerSpecBuilder.STOP_GRACE_SECONDS,
          ),
        ),
      );
    await this.store.patch(key, (a) => {
      a.stopped = true;
    });
  }

  /** Its containers go; its data, `.env` and releases stay, so a deploy brings it back. */
  public async remove(app: AppRecord): Promise<void> {
    const key = AppStore.appKey(app.name, app.env);
    this.cancelWatch(key);
    await this.docker
      .removeContainer(DockerClient.candidateName(key))
      .catch(() => {});
    if (!app.static) {
      await this.retire(app.replicas ?? []);
      await this.docker
        .removeContainer(DockerClient.containerName(key))
        .catch(() => {});
    }
    await this.store.remove(key);
  }

  /**
   * Put an app back on `target`. An archive app swaps `current` on disk,
   * then the store, then restarts, in that order, so a failure leaves it
   * pointing wholly at one release. An image app has no release folder: its
   * previous image, port, health path and volumes go back in the store,
   * then it restarts.
   */
  public async rollbackTo(
    app: AppRecord,
    target: RollbackTarget,
  ): Promise<void> {
    const key = AppStore.appKey(app.name, app.env);
    let back: AppRecord;
    let label: string;
    if (typeof target === "string") {
      label = target;
      try {
        AppDeployer.swapRelease(this.instance(app), target);
      } catch (error) {
        throw new AlephaError(
          `could not point current at ${target}, the app is still on ${app.release}: ${(error as Error).message}`,
        );
      }
      back = await this.store.patch(key, (a) => {
        a.release = target;
      });
    } else {
      label = target.release;
      back = await this.store.patch(key, (a) => {
        a.image = target.image;
        a.release = target.release;
        if (target.containerPort === undefined) delete a.containerPort;
        else a.containerPort = target.containerPort;
        if (target.healthPath === undefined) delete a.healthPath;
        else a.healthPath = target.healthPath;
        if (target.volumes?.length) a.volumes = target.volumes;
        else delete a.volumes;
      });
      await this.prepareRuntime(back);
    }
    try {
      if (await this.running(back)) await this.replace(back);
      else await this.start(back);
    } catch (error) {
      throw new AlephaError(
        `${label} is current again but did not start: ${(error as Error).message}`,
      );
    }
  }

  protected cancelWatch(key: string): void {
    this.watchdog.cancel(key);
  }

  /** Abort every active rollback watch so daemon stop returns immediately. */
  public cancelAllWatches(): void {
    this.watchdog.cancelAll();
  }

  /**
   * Undo a release that fails in its first two minutes: probe it every ten
   * seconds, and after three failures in a row put it back on the release
   * that was serving before. Code only: migrations stay applied, which is
   * why the window is short. A newer deploy, a stop or a remove cancels it.
   */
  public watchAndRollback(
    app: AppRecord,
    previous: RollbackTarget,
  ): Promise<"held" | "rolled-back" | "cancelled" | "failed"> {
    return this.watchdog.watch(app, previous, {
      claim: (key, what) => this.claim(key, what),
      rollbackTo: (current, target) => this.rollbackTo(current, target),
      windowMillis: this.rollbackWindowMillis,
      intervalMillis: this.rollbackIntervalMillis,
    });
  }
}
