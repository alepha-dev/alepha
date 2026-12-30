import { randomBytes } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { MachineAppOutcome } from "@lore/core/machine";
import { $hook, $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";

import { Backups } from "../backups/Backups.ts";
import { HostChangeNotifier } from "../backups/HostChangeNotifier.ts";
import { ConfigStore } from "../config/ConfigStore.ts";
import { StateStore } from "../config/StateStore.ts";
import { BayDaemon } from "../daemon/BayDaemon.ts";
import { InFlight } from "../daemon/InFlight.ts";
import { Ledger } from "../daemon/Ledger.ts";
import { ControlRefusal, DeployFailure } from "../errors/BayErrors.ts";
import {
  checkAppSecret,
  isBayOwned,
  loadEnvFile,
  refuseBayOwned,
  writeEnvFile,
} from "../helpers/appEnv.ts";
import { appsRestartOn } from "../helpers/appsRestartOn.ts";
import { RUNTIME_IMAGES, imageRef } from "../helpers/runtimeImages.ts";
import { LoreCommands } from "../link/LoreCommands.ts";
import { MachineInventory } from "../link/MachineInventory.ts";
import type { CommandContext } from "../link/MachineLink.ts";
import { Stacks } from "../stacks/Stacks.ts";
import {
  AppDeployer,
  type DeployResult,
  type ImageDeployOptions,
  type ImageDeployResult,
} from "./AppDeployer.ts";
import {
  AppLogReader,
  type LogFilter,
  type ReplicaLogLine,
} from "./AppLogReader.ts";
import { type AppRecord, AppStore } from "./AppStore.ts";
import { AppSupervisor } from "./AppSupervisor.ts";
import { ContainerSpecBuilder } from "./ContainerSpecBuilder.ts";
import { DockerClient } from "./DockerClient.ts";
import { ImagePruner } from "./ImagePruner.ts";
import { ReplicaHealth } from "./ReplicaHealth.ts";

export { DeployFailure };
export type { LogFilter, ReplicaLogLine };

export interface DeployInput {
  artifact: string;
  name?: string;
  env: string;
  domains?: string[];
  slice?: string;
  secrets?: Record<string, string>;
  appSecretCandidate?: string;
  /** The backup policy the app declares: the `app` layer. */
  backupPolicy?: Record<string, unknown>;
  /** How many replicas it runs from this deploy on; else the count it ran at. */
  replicas?: number;
}

export interface DeployOutcome {
  result: DeployResult;
  url?: string;
  warning?: string;
  image?: string;
  pruned: string[];
  /** The pre-deploy backup taken, when the policy asks for one. */
  preDeployBackup?: string;
  /** What a first deploy did with its empty database: restored, or why not. */
  database?: Record<string, unknown>;
}

/**
 * Bay's `apps` module: app instances deployed from `alepha pack`
 * artifacts, run as hardened containers, replaced blue/green, and rolled
 * back when a release fails its first two minutes. Linux only, like the
 * Go Bay's deploy role: on macOS the config refuses `apps:enabled`.
 */
export class Apps {
  protected readonly log = $logger();
  protected readonly config = $inject(ConfigStore);
  protected readonly state = $inject(StateStore);
  protected readonly daemon = $inject(BayDaemon);
  protected readonly lore = $inject(LoreCommands);
  protected readonly inventory = $inject(MachineInventory);
  protected readonly store = $inject(AppStore);
  protected readonly deployer = $inject(AppDeployer);
  protected readonly ledger = $inject(Ledger);
  public readonly supervisor = $inject(AppSupervisor);
  protected readonly replicaHealth = $inject(ReplicaHealth);
  protected readonly logReader = $inject(AppLogReader);
  protected readonly backups = $inject(Backups);
  protected readonly hostChanges = $inject(HostChangeNotifier);
  protected readonly stacks = $inject(Stacks);
  protected readonly images = $inject(ImagePruner);
  protected readonly dateTime = $inject(DateTimeProvider);
  /** Every command and control call running: the stop waits for them. */
  public readonly inFlight = new InFlight();
  protected root?: string;

  protected readonly onConfigure = $hook({
    on: "configure",
    handler: () => {
      this.daemon.register({
        name: "apps",
        restartOn: appsRestartOn,
        start: async ({ paths }) => {
          this.inFlight.open();
          if (!this.config.current.apps.enabled) return;
          this.root = this.config.current.apps.dataDir ?? paths.dataDir;
          this.supervisor.use(this.root);
          await this.reconcile();
        },
        stop: async () => {
          this.supervisor.cancelAllWatches();
          this.inFlight.close();
          if (!(await this.inFlight.drain())) {
            this.log.warn(
              "An app operation was still running when Bay stopped: what it changes is not recorded",
              { running: this.inFlight.size },
            );
          }
        },
      });
      this.inventory.register("apps", () => this.inventoryPart());
    },
  });

  public get rootDir(): string {
    return this.appsRoot;
  }

  protected get appsRoot(): string {
    if (!this.root || !this.config.current.apps.enabled) {
      throw new ControlRefusal(
        { status: 409 },
        { message: "apps is off on this Bay (bay set apps true, on Linux)" },
      );
    }
    return this.root;
  }

  /**
   * On boot: every app that is not stopped runs. A container whose
   * definition is the one Bay would create now is left running; any other
   * is started again.
   */
  public async reconcile(): Promise<void> {
    for (const app of this.store.list()) {
      // Compose runs a stack's services; an app service waits for its first deploy.
      if (
        app.stopped ||
        app.static ||
        AppStore.isComposeMember(app) ||
        (app.serviceKind === "app" && !app.release)
      )
        continue;
      const key = AppStore.appKey(app.name, app.env);
      if (!app.replicas?.length) {
        try {
          this.log.info("Starting an app on boot", { app: key });
          await this.supervisor.start(app);
        } catch (error) {
          this.log.error("An app did not start on boot", { app: key, error });
        }
        continue;
      }
      // Replica by replica: one that is not the container Bay would create
      // now is started again alone, its siblings serving on.
      for (const replica of app.replicas) {
        try {
          const spec = await this.supervisor.containerSpec(app, replica.port, {
            index: replica.index,
            count: AppStore.replicaCountOf(app),
          });
          const reason = await this.supervisor.docker.adoptable(
            replica.container,
            spec,
          );
          if (!reason) continue;
          this.log.info("Starting a replica on boot", {
            app: key,
            replica: replica.index,
            reason,
          });
          await this.supervisor.startReplica(app, replica);
        } catch (error) {
          this.log.error("A replica did not start on boot", {
            app: key,
            replica: replica.index,
            error,
          });
        }
      }
    }
  }

  protected claim(key: string, what: string): () => void {
    return this.supervisor.claim(key, what);
  }

  public app(key: string): AppRecord {
    const app = this.store.get(key);
    if (!app)
      throw new ControlRefusal(
        { status: 404 },
        { message: `no app ${key} on this Bay` },
      );
    return app;
  }

  /**
   * Deploy an artifact. A running app is replaced blue/green, and a release
   * that never becomes ready leaves the previous container serving; one that
   * was not running is started, and rolled back to its previous release if
   * it does not come up. Either way a new release is watched for two minutes.
   */
  public deploy(input: DeployInput): Promise<DeployOutcome> {
    // An upgrade waits for it (#Q5301).
    const what = input.name ? AppStore.appKey(input.name, input.env) : "an app";
    return this.ledger.run(`deploy ${what}`, async () => {
      const outcome = await this.deployArtifact(input);
      this.hostChanges.notify(`app-deploy:${what}`);
      return outcome;
    });
  }

  protected async deployArtifact(input: DeployInput): Promise<DeployOutcome> {
    const root = this.appsRoot;
    // The name keys the lock, the pre-deploy backup and blue/green: a
    // deploy without one would skip all three on a running app.
    if (!input.name)
      throw new ControlRefusal(
        "a deploy needs the app's name (--name): it is what Bay locks, backs up and swaps blue/green",
      );
    const key = AppStore.appKey(input.name, input.env);
    const release = this.claim(key, "deploy");
    try {
      const existing = this.store.get(key);
      const blueGreen = Boolean(
        existing &&
        !existing.static &&
        !existing.stopped &&
        (await this.supervisor.running(existing)),
      );
      const deployStart = this.dateTime.now().toDate();
      if (input.backupPolicy && existing)
        await this.backups.declare(key, input.backupPolicy).catch((error) => {
          throw new DeployFailure(
            { running: blueGreen },
            { message: `backup policy: ${(error as Error).message}` },
          );
        });
      const preDeployBackup = existing
        ? await this.backups.beforeDeploy(key).catch((error) => {
            throw new DeployFailure(
              { running: blueGreen },
              {
                message: `the pre-deploy backup failed, so nothing was deployed: ${(error as Error).message}`,
              },
            );
          })
        : undefined;
      const hold = blueGreen ? () => {} : this.supervisor.hold(key);
      let result: DeployResult;
      try {
        result = await this.deployer.run({
          root,
          artifact: input.artifact,
          name: input.name,
          env: input.env,
          domains: input.domains,
          baseDomain: this.config.current.apps.baseDomain,
          slice: input.slice,
          secrets: input.secrets,
          appSecretCandidate: input.appSecretCandidate,
          replicas: input.replicas,
        });
      } catch (error) {
        hold();
        throw new DeployFailure(
          { running: blueGreen },
          { message: (error as Error).message },
        );
      }
      let app = result.app;
      let database: Record<string, unknown> | undefined;
      try {
        const deployed = AppStore.appKey(app.name, app.env);
        if (input.backupPolicy && !existing)
          await this.backups.declare(deployed, input.backupPolicy);
        if (result.databaseCreated) {
          database = await this.backups.autoRestore(
            deployed,
            deployStart,
            result.secretSource === AppDeployer.SECRET_MINTED,
          );
          app = this.store.get(deployed) ?? app;
        }
        if (!app.static) await this.supervisor.prepareRuntime(app);
        if (blueGreen) await this.supervisor.replace(app);
        else await this.supervisor.start(app);
      } catch (error) {
        throw await (blueGreen
          ? this.restoreCandidate(result, error as Error, existing)
          : this.restoreUnstartable(result, error as Error));
      } finally {
        hold();
      }
      if (result.previous && result.previous !== result.release) {
        void this.supervisor.watchAndRollback(app, result.previous);
      }
      const pruned = this.deployer.pruneReleases(root, app, result.previous);
      const runtime = app.static ? undefined : this.supervisor.runtimeRef(app);
      const domain = AppStore.domainOf(app);
      return {
        result,
        url: domain ? `https://${domain}/` : undefined,
        warning: runtime?.warning,
        image: runtime?.ref,
        pruned,
        preDeployBackup,
        database,
      };
    } finally {
      release();
    }
  }

  /**
   * Deploy an image app: register it, then start it, blue/green when it
   * serves. A failure puts the previous record back, so the instance names
   * what is actually running; a first deploy that fails is removed.
   */
  public deployImage(
    input: Omit<ImageDeployOptions, "root" | "baseDomain">,
  ): Promise<AppRecord> {
    return this.ledger.run(
      `deploy ${AppStore.appKey(input.name, input.env)}`,
      () => this.deployImageNow(input),
    );
  }

  protected async deployImageNow(
    input: Omit<ImageDeployOptions, "root" | "baseDomain">,
  ): Promise<AppRecord> {
    const root = this.appsRoot;
    const key = AppStore.appKey(input.name, input.env);
    const release = this.claim(key, "deploy");
    try {
      const existing = this.store.get(key);
      const wasRunning = Boolean(
        existing &&
        !existing.stopped &&
        (await this.supervisor.running(existing)),
      );
      let result: ImageDeployResult;
      try {
        result = await this.deployer.runImage({
          ...input,
          root,
          baseDomain: this.config.current.apps.baseDomain,
        });
      } catch (error) {
        throw new DeployFailure(
          { running: wasRunning },
          { message: (error as Error).message },
        );
      }
      try {
        await this.supervisor.prepareRuntime(result.app);
        if (wasRunning) await this.supervisor.replace(result.app);
        else await this.supervisor.start(result.app);
      } catch (error) {
        // Put the .env back as it was: an archive app that failed to become
        // an image app needs its archive keys again.
        if (result.previousEnv.exists) {
          writeFileSync(
            result.previousEnv.path,
            result.previousEnv.content ?? "",
            { mode: 0o600 },
          );
        } else {
          rmSync(result.previousEnv.path, { force: true });
        }
        if (result.previous) {
          if (!wasRunning) {
            const kept = new Set(
              (result.previous.replicas ?? []).map((r) => r.container),
            );
            const started = this.store.get(key)?.replicas ?? [];
            await Promise.all(
              started
                .filter((r) => !kept.has(r.container))
                .map((r) =>
                  this.supervisor.docker
                    .removeContainer(r.container)
                    .catch(() => {}),
                ),
            );
          }
          await this.store.upsert(result.previous);
        } else {
          await this.supervisor.remove(result.app).catch(() => {});
        }
        await this.images.remove([input.image]);
        throw new DeployFailure(
          { running: wasRunning },
          {
            message: `${key} did not become ready on ${input.image}: ${(error as Error).message}`,
          },
        );
      }
      const deployed = this.app(key);
      this.hostChanges.notify(`app-deploy-image:${key}`);
      if (
        result.previous &&
        result.previous.runtime === "image" &&
        result.previous.image &&
        result.previous.image !== deployed.image
      ) {
        void this.supervisor.watchAndRollback(deployed, {
          image: result.previous.image,
          release: result.previous.release,
          containerPort: result.previous.containerPort,
          healthPath: result.previous.healthPath,
          volumes: result.previous.volumes,
        });
      }
      await this.images.pruneApp(
        key,
        result.previous?.runtime === "image"
          ? result.previous.image
          : undefined,
      );
      return deployed;
    } finally {
      release();
    }
  }

  /** The new container never became ready: the previous one kept serving; `current` goes back. */
  protected async restoreCandidate(
    result: DeployResult,
    cause: Error,
    before?: AppRecord,
  ): Promise<DeployFailure> {
    const key = AppStore.appKey(result.app.name, result.app.env);
    const detail: DeployFailure["data"] = {
      release: result.release,
      running: true,
    };
    // The pool that kept serving keeps its count: a refused `--replicas 8`
    // must not make the next restart or reboot start eight.
    await this.store
      .patch(key, (a) => {
        if (before?.replicaCount === undefined) delete a.replicaCount;
        else a.replicaCount = before.replicaCount;
      })
      .catch(() => {});
    if (result.previous && result.previous !== result.release) {
      try {
        AppDeployer.swapRelease(
          this.supervisor.instance(result.app),
          result.previous,
        );
        await this.store.patch(key, (a) => {
          a.release = result.previous!;
        });
        detail.rolledBackTo = result.previous;
      } catch (error) {
        this.log.error(
          "The candidate failed and current could not be put back",
          { app: key, error },
        );
      }
    }
    return new DeployFailure(detail, {
      message: `release ${result.release} did not become ready and was never switched to; ${key} kept serving: ${cause.message}`,
    });
  }

  /** A release that will not boot, on an app that was not serving: back to the previous one. */
  protected async restoreUnstartable(
    result: DeployResult,
    cause: Error,
  ): Promise<DeployFailure> {
    const key = AppStore.appKey(result.app.name, result.app.env);
    const detail: DeployFailure["data"] = {
      release: result.release,
      running: false,
    };
    if (!result.previous || result.previous === result.release) {
      return new DeployFailure(detail, {
        message: `${key} is DOWN: release ${result.release} did not become ready and there is no earlier release to fall back to: ${cause.message}`,
      });
    }
    try {
      await this.supervisor.rollbackTo(this.app(key), result.previous);
    } catch (error) {
      return new DeployFailure(detail, {
        message: `${key} is DOWN: release ${result.release} did not become ready AND the rollback to ${result.previous} failed: ${cause.message} (rollback: ${(error as Error).message})`,
      });
    }
    detail.rolledBackTo = result.previous;
    detail.running = true;
    return new DeployFailure(detail, {
      message: `release ${result.release} did not become ready and was rolled back to ${result.previous}, which is serving again: ${cause.message}`,
    });
  }

  public async start(key: string): Promise<void> {
    if (await this.composeVerb("start", key)) return;
    const release = this.claim(key, "start");
    try {
      await this.supervisor.prepareRuntime(this.app(key));
      await this.supervisor.start(this.app(key));
    } finally {
      release();
    }
  }

  public async stop(key: string): Promise<void> {
    if (await this.composeVerb("stop", key)) return;
    const release = this.claim(key, "stop");
    try {
      await this.supervisor.stop(this.app(key));
    } finally {
      release();
    }
  }

  /** Refuses an app nobody runs: `start` is the way back from `stop`. */
  public async restart(key: string): Promise<void> {
    if (await this.composeVerb("restart", key)) return;
    const release = this.claim(key, "restart");
    try {
      const app = this.app(key);
      if (app.stopped)
        throw new ControlRefusal(
          { status: 409 },
          { message: `${key} is stopped: start it instead` },
        );
      await this.supervisor.restart(app);
    } finally {
      release();
    }
  }

  /** Unregister and stop serving; its data, `.env` and releases stay. */
  public async remove(key: string): Promise<void> {
    const app = this.app(key);
    if (app.stack)
      throw new ControlRefusal(
        { status: 409 },
        {
          message: `${key} is a service of ${app.stack}/${app.env}: remove it from the compose file, or destroy the stack (bay stacks destroy ${app.stack}/${app.env})`,
        },
      );
    const release = this.claim(key, "remove");
    try {
      await this.supervisor.remove(this.app(key));
    } finally {
      release();
    }
  }

  /** A verb on a service Compose runs goes through Compose. */
  protected async composeVerb(
    verb: "start" | "stop" | "restart",
    key: string,
  ): Promise<boolean> {
    const app = this.app(key);
    if (!AppStore.isComposeMember(app)) return false;
    await this.stacks.service(verb, app.stack!, app.env, app.service!);
    return true;
  }

  /**
   * The tail of the app's output: every replica's, merged in time order and
   * prefixed `[#idx]` when it runs more than one, or the one `replica` names.
   */
  public logs(
    key: string,
    lines = 200,
    replica: number | "all" = "all",
    filter: LogFilter = {},
  ): Promise<ReplicaLogLine[]> {
    return this.logReader.read(this.app(key), lines, replica, filter);
  }

  /** Run the app at `n` replicas; a service Compose runs is scaled by its compose file. */
  public async scale(key: string, n: number) {
    const app = this.app(key);
    if (AppStore.isComposeMember(app))
      throw new ControlRefusal(
        { status: 409 },
        {
          message: `${key} is a service Compose runs: only an app service (x-lore.app) has replicas`,
        },
      );
    const release = this.claim(key, "scale");
    try {
      return { key, ...(await this.supervisor.scale(app, n)) };
    } finally {
      release();
    }
  }

  /** The app's own variables; Bay-owned keys are shown by name only. */
  public env(key: string): { values: Record<string, string>; owned: string[] } {
    const env = loadEnvFile(
      join(this.supervisor.instance(this.app(key)), ".env"),
    );
    const values: Record<string, string> = {};
    const owned: string[] = [];
    for (const [k, v] of Object.entries(env)) {
      if (isBayOwned(k)) owned.push(k);
      else values[k] = v;
    }
    return { values, owned: owned.sort() };
  }

  /** Set or unset the app's own variables, then restart it when it runs. */
  public async setEnv(
    key: string,
    set: Record<string, string>,
    unset: string[] = [],
  ): Promise<string[]> {
    refuseBayOwned(set);
    refuseBayOwned(Object.fromEntries(unset.map((k) => [k, ""])));
    const app = this.app(key);
    if (app.static)
      throw new ControlRefusal(
        { status: 409 },
        { message: `${key} is a static site: it has no environment` },
      );
    const path = join(this.supervisor.instance(app), ".env");
    const env = loadEnvFile(path);
    const changed: string[] = [];
    for (const [k, v] of Object.entries(set)) {
      if (env[k] !== v) changed.push(k);
      env[k] = v;
    }
    for (const k of unset) {
      if (k in env) changed.push(k);
      delete env[k];
    }
    if (!changed.length) return [];
    writeEnvFile(path, env);
    this.hostChanges.notify(`app-env:${key}`);
    if (!app.stopped) await this.restart(key);
    return changed.sort();
  }

  /**
   * Replace the instance's APP_SECRET with a fresh key, or the one given:
   * every session it signed is signed out, every link it signed stops
   * verifying. The new key is escrowed with Lore at the next deploy.
   */
  public async replaceSecret(key: string, value?: string): Promise<void> {
    const app = this.app(key);
    if (app.static)
      throw new ControlRefusal(
        { status: 409 },
        { message: `${key} is a static site: it has no APP_SECRET` },
      );
    const next = value ?? randomBytes(32).toString("hex");
    checkAppSecret(next);
    const path = join(this.supervisor.instance(app), ".env");
    const env = loadEnvFile(path);
    env.APP_SECRET = next;
    writeEnvFile(path, env);
    this.hostChanges.notify(`app-secret:${key}`);
    await this.store.patch(key, (a) => {
      a.secretSource = value ? "operator" : "minted";
    });
    if (!app.stopped) await this.restart(key);
  }

  /** Memory, pids, and which hardening is relaxed; applied by a restart. */
  public async harden(
    key: string,
    options: {
      memory?: string;
      pids?: string;
      relax?: string[];
      enforce?: string[];
    },
  ): Promise<AppRecord> {
    if (
      this.app(key).runtime === "image" &&
      (options.relax?.length || options.enforce?.length)
    ) {
      throw new ControlRefusal(
        `${key} is an image app: it runs with its image's own user and capabilities already`,
      );
    }
    for (const what of [...(options.relax ?? []), ...(options.enforce ?? [])]) {
      if (!ContainerSpecBuilder.RELAXABLE.includes(what))
        throw new ControlRefusal(
          `"${what}" is not something Bay relaxes: ${ContainerSpecBuilder.RELAXABLE.join(", ")}`,
        );
    }
    const memory =
      options.memory === undefined
        ? undefined
        : ContainerSpecBuilder.parseMemory(options.memory);
    const pids =
      options.pids === undefined
        ? undefined
        : ContainerSpecBuilder.parsePids(options.pids);
    const app = await this.store.patch(key, (a) => {
      if (options.memory !== undefined) a.memoryBytes = memory;
      if (options.pids !== undefined) a.pidsLimit = pids;
      const relaxed = new Set(a.relaxed ?? []);
      for (const r of options.relax ?? []) relaxed.add(r);
      for (const r of options.enforce ?? []) relaxed.delete(r);
      a.relaxed = [...relaxed].sort();
    });
    if (!app.stopped && !app.static) await this.restart(key);
    return app;
  }

  /** Each runtime image, its pinned ref, and the lock `pull` recorded. */
  public runtimes() {
    const locks = (this.state.current.runtimes?.locks ?? {}) as Record<
      string,
      string
    >;
    return RUNTIME_IMAGES.map((image) => ({
      runtime: image.runtime,
      major: image.major,
      tag: image.tag,
      ref: locks[image.tag] || imageRef(image),
      locked: Boolean(locks[image.tag]),
    }));
  }

  /** Resolve each runtime tag to its newest digest, and record it: a patched base image reaches the apps at their next restart. */
  public async pullRuntimes(): Promise<Array<{ tag: string; ref: string }>> {
    const pulled: Array<{ tag: string; ref: string }> = [];
    for (const image of RUNTIME_IMAGES) {
      const ref = await this.supervisor.docker.resolveDigest(image.tag);
      pulled.push({ tag: image.tag, ref });
    }
    await this.state.update((state) => {
      state.runtimes.locks = Object.fromEntries(
        pulled.map((p) => [p.tag, p.ref]),
      );
    });
    return pulled;
  }

  public async status(key?: string) {
    const apps = key ? [this.app(key)] : this.store.list();
    return Promise.all(
      apps.map(async (app) => {
        const k = AppStore.appKey(app.name, app.env);
        // A service Compose runs has no replicas: its one container is it.
        const compose = AppStore.isComposeMember(app);
        const replicas =
          app.static || compose
            ? []
            : await this.supervisor.replicaStates(app).catch(() => []);
        const state = app.static
          ? app.stopped
            ? "stopped"
            : "serving"
          : app.stopped
            ? "stopped"
            : compose
              ? await this.supervisor.docker
                  .state(DockerClient.containerName(k))
                  .catch(() => "unknown")
              : ContainerSpecBuilder.poolState(replicas.map((r) => r.state));
        return {
          key: k,
          name: app.name,
          env: app.env,
          stack: app.stack,
          service: app.service,
          serviceKind: app.serviceKind,
          stackApp: app.stackApp,
          stackReplicas: app.stackReplicas,
          domains: app.domains,
          release: app.release,
          runtime: app.runtime,
          image: app.image,
          ...(app.volumes?.length ? { volumes: app.volumes } : {}),
          state,
          port: app.hostPort ?? app.port,
          replicaCount:
            app.static || compose ? undefined : AppStore.replicaCountOf(app),
          replicas: replicas.map((r) => ({
            index: r.index,
            port: r.port,
            state: r.state,
            // Serving: running, and not out of the proxy's pool.
            healthy:
              r.state === "running" && !this.replicaHealth.isEjected(r.port),
            restarts: r.restarts,
          })),
          memoryBytes: app.memoryBytes,
          pidsLimit: app.pidsLimit,
          relaxed: app.relaxed ?? [],
          deployedAt: app.deployedAt,
          lastRequestAt: app.lastRequestAt,
        };
      }),
    );
  }

  protected async inventoryPart(): Promise<
    Record<string, unknown> | undefined
  > {
    if (!this.config.current.apps.enabled || !this.root) return undefined;
    const now = this.dateTime.now().toDate();
    const list = await this.status().catch(() => []);
    // Each app's backups in the host shape (#Q5104), so Lore reads a
    // machine copy's Backups tab and freshness tile like a Bay host's.
    return {
      list: list.map((row) => {
        const app = this.store.get(row.key);
        return app
          ? { ...row, ...this.backups.inventoryFields(app, now) }
          : row;
      }),
    };
  }

  // ---------------------------------------------------------------- the link

  /**
   * The artifact a deploy names, held under `<root>/artifacts/<sha256>`:
   * downloaded once, checked against the digest the command names and the
   * one Lore sends, and kept for the next deploy of the same build.
   */
  public pullArtifact(
    id: string,
    sha256: string,
    context: CommandContext,
  ): Promise<string> {
    return this.lore.pullArtifact(this.appsRoot, id, sha256, context);
  }

  /** Keep the newest artifacts only. */
  protected pruneArtifacts(): void {
    this.lore.pruneArtifacts(this.appsRoot);
  }

  /** Upload what an app command did, then ack it. */
  public finish(
    id: string,
    context: CommandContext,
    outcome: MachineAppOutcome,
  ): Promise<void> {
    return this.lore.finish(id, context, outcome, "an app command's outcome");
  }
}
