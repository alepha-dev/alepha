import { join } from "node:path";

import { $hook, $inject, AlephaError } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";

import {
  type AppBackupState,
  type AppRecord,
  AppStore,
  type BackupRecord,
} from "../apps/AppStore.ts";
import { AppSupervisor } from "../apps/AppSupervisor.ts";
import { ConfigStore } from "../config/ConfigStore.ts";
import { StateStore } from "../config/StateStore.ts";
import { BayInfo } from "../core/BayInfo.ts";
import { BayDaemon } from "../daemon/BayDaemon.ts";
import { Ledger } from "../daemon/Ledger.ts";
import { BackupRefused, ControlRefusal } from "../errors/BayErrors.ts";
import { loadEnvFile, writeEnvFile } from "../helpers/appEnv.ts";
import {
  BUILT_IN_POLICY,
  type BackupPolicy,
  type EffectivePolicy,
  isDue,
  keepsEverything,
  policyLine,
  readPolicy,
  resolvePolicy,
} from "../helpers/policy.ts";
import { TAG_PRE_DEPLOY, TAG_PRE_RESTORE } from "../helpers/retention.ts";
import { discoverSqlite } from "../helpers/sqlite.ts";
import { MachineInventory } from "../link/MachineInventory.ts";
import { MachineLink } from "../link/MachineLink.ts";
import {
  BackupInventory,
  type InventoryBackupFields,
  type TargetHealth,
} from "./BackupInventory.ts";
import {
  BackupStore,
  type BackupResult,
  type Fetched,
  NotRolledBackError,
} from "./BackupStore.ts";
import type { BackupTarget } from "./BackupTarget.ts";
import { BackupTargetProvider } from "./BackupTargetProvider.ts";
import { HostChangeNotifier } from "./HostChangeNotifier.ts";
import { ServiceDumpRegistry } from "./ServiceDumpRegistry.ts";

export { BackupRefused };
export type { InventoryBackupFields, TargetHealth };

export interface RestoreOptions {
  /** A backup key or stamp; else the newest, at or before `at`. */
  key?: string;
  at?: string;
  dryRun?: boolean;
  /** Bring the backup's APP_SECRET even over a current one, signing every session out. */
  withKey?: boolean;
  reason?: string;
  trigger: string;
}

/**
 * Bay's backups of app databases: every SQLite file of an instance's
 * `data/`, snapshotted hot with `VACUUM INTO`, checked, gzipped and
 * streamed to the backup target (S3 or folder), with a signed manifest; on a
 * schedule, before a deploy, and by hand.
 */
export class Backups {
  protected static readonly TICK_MILLIS = 60_000;
  protected static readonly PROBE_EVERY_MILLIS = 5 * 60_000;
  /** Failed probes in a row before the target is down rather than degraded. */
  protected static readonly DOWN_AFTER = 3;

  protected readonly log = $logger();
  protected readonly config = $inject(ConfigStore);
  protected readonly state = $inject(StateStore);
  protected readonly info = $inject(BayInfo);
  protected readonly daemon = $inject(BayDaemon);
  protected readonly link = $inject(MachineLink);
  protected readonly inventory = $inject(MachineInventory);
  protected readonly store = $inject(AppStore);
  protected readonly supervisor = $inject(AppSupervisor);
  protected readonly ledger = $inject(Ledger);
  protected readonly hostChanges = $inject(HostChangeNotifier);
  protected readonly targets = $inject(BackupTargetProvider);
  protected readonly backupInventory = $inject(BackupInventory);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly serviceDumps = $inject(ServiceDumpRegistry);
  protected readonly retries = new Map<
    string,
    { failures: number; at: number }
  >();
  protected readonly running = new Set<string>();
  protected timer?: ReturnType<typeof setInterval>;
  protected probedAt = 0;
  public health: TargetHealth = { status: "unknown", failures: 0 };
  public hostBackupTick?: (now: Date) => Promise<void>;

  /** A target a test builds; otherwise the config's. */
  public get targetOverride(): BackupTarget | undefined {
    return this.targets.targetOverride;
  }

  public set targetOverride(target: BackupTarget | undefined) {
    this.targets.targetOverride = target;
  }

  protected readonly onConfigure = $hook({
    on: "configure",
    handler: () => {
      this.daemon.register({
        name: "backups",
        start: () => {
          if (!this.config.current.apps.enabled) return;
          this.timer = setInterval(() => void this.tick(), Backups.TICK_MILLIS);
        },
        stop: () => {
          clearInterval(this.timer);
        },
      });
      this.inventory.register("backups", async () =>
        this.config.current.apps.enabled ? this.inventoryPart() : undefined,
      );
    },
  });

  // -------------------------------------------------------------- target

  /** The configured target's store, or undefined when backups have nowhere to go. */
  public target(): BackupStore | undefined {
    return this.targets.target();
  }

  protected requireTarget(): BackupStore {
    const store = this.target();
    if (!store)
      throw new BackupRefused(
        "backups have nowhere to go: set apps:backup:endpoint, :bucket, :accessKeyId and :secretAccessKey (bay set)",
      );
    return store;
  }

  /** Ask the target once and record how it answered. */
  public async probe(): Promise<TargetHealth> {
    const store = this.target();
    const now = this.dateTime.nowISOString();
    const prev = this.health.status;
    if (!store) {
      this.health = { status: "unconfigured", failures: 0 };
      return this.health;
    }
    this.health.label = store.target.label;
    this.health.lastProbeAt = now;
    try {
      await store.target.probe();
      if (prev === "down" || prev === "degraded")
        this.log.info("The backup target answers again", {
          target: this.health.label,
        });
      this.health = {
        ...this.health,
        status: "ok",
        failures: 0,
        lastError: undefined,
      };
    } catch (error) {
      const failures = this.health.failures + 1;
      this.health = {
        ...this.health,
        failures,
        lastError: BackupInventory.clip((error as Error).message),
        status: failures >= Backups.DOWN_AFTER ? "down" : "degraded",
      };
      if (this.health.status === "down" && prev !== "down")
        this.log.error("The backup target is down", {
          target: this.health.label,
          error: this.health.lastError,
        });
    }
    if (this.health.status !== prev) {
      this.health.since = now;
      if (this.health.status === "down")
        this.emit("target.down", undefined, {
          error: this.health.lastError,
        });
      else if (this.health.status === "ok" && prev === "down")
        this.emit("target.up", undefined, {});
    }
    return this.health;
  }

  // -------------------------------------------------------------- policy

  public effective(app: AppRecord): EffectivePolicy {
    const b = this.config.current.apps.backup;
    const global: BackupPolicy = {
      ...b.policy,
      enabled: b.enabled,
      schedule: b.policy?.schedule ?? { cron: b.schedule },
    };
    return resolvePolicy([
      { source: "built-in", policy: BUILT_IN_POLICY },
      { source: "global", policy: global },
      { source: "app", policy: app.backup?.declared as BackupPolicy },
      { source: "operator", policy: app.backup?.operator as BackupPolicy },
    ]);
  }

  /** Set (or clear, with null) the operator layer of an app's policy. */
  public async setPolicy(key: string, raw: unknown): Promise<EffectivePolicy> {
    const policy = raw == null ? undefined : readPolicy(raw);
    const app = await this.patchBackup(key, (b) => {
      b.operator = policy as Record<string, unknown> | undefined;
    });
    const effective = this.effective(app);
    this.log.info("Backup policy set", {
      app: key,
      policy: policyLine(effective),
    });
    this.emit("backup.policy-changed", app, {
      policy: BackupInventory.clip(policyLine(effective)),
    });
    return effective;
  }

  /** Record the policy the app declared in its deploy: the `app` layer. */
  public async declare(key: string, raw: unknown): Promise<void> {
    const policy = raw == null ? undefined : readPolicy(raw);
    await this.patchBackup(key, (b) => {
      b.declared = policy as Record<string, unknown> | undefined;
    });
  }

  protected async patchBackup(
    key: string,
    change: (b: AppBackupState) => void,
  ): Promise<AppRecord> {
    return this.store.patch(key, (app) => {
      app.backup ??= {};
      change(app.backup);
    });
  }

  // -------------------------------------------------------------- backup

  protected app(key: string): AppRecord {
    const app = this.store.get(key);
    if (!app)
      throw new ControlRefusal(
        { status: 404 },
        { message: `no app ${key} on this Bay` },
      );
    return app;
  }

  protected dataDir(app: AppRecord): string {
    return join(this.supervisor.instance(app), "data");
  }

  protected instance(app: AppRecord): string {
    return AppStore.instanceSegment(app.name, app.env);
  }

  protected backsUp(app: AppRecord): string | undefined {
    if (app.static) return "a static site has no database to back up";
    if (app.runtime === "image")
      return "an image app keeps its data where its image says: Bay provisions no database for it, so there is nothing to back up";
    return undefined;
  }

  /**
   * Take one backup. `schedule` and `pre-deploy` wait while the app is held
   * (its restore is pending); a backup by hand and a pre-restore one do not.
   */
  public backup(
    key: string,
    options: { trigger: string; tag?: string } = { trigger: "manual" },
  ): Promise<BackupResult & { pruned: string[]; pruneSuspended?: string }> {
    // An upgrade waits for it (#Q5301).
    return this.ledger.run(`backup ${key}`, () =>
      this.takeBackup(key, options),
    );
  }

  protected async takeBackup(
    key: string,
    options: { trigger: string; tag?: string },
  ): Promise<BackupResult & { pruned: string[]; pruneSuspended?: string }> {
    const app = this.app(key);
    const refusal = this.backsUp(app);
    if (refusal) throw new BackupRefused(refusal);
    const store = this.requireTarget();
    if (
      app.backup?.restorePending &&
      (options.trigger === "schedule" || options.trigger === "pre-deploy")
    )
      throw new BackupRefused(
        `${key} started on an empty database its backups were not restored into (${app.backup.restorePending.reason}): run \`bay apps restore ${key}\`, or \`bay apps restore ${key} --dismiss\` to keep it`,
      );
    if (this.running.has(key))
      throw new ControlRefusal(
        { status: 409 },
        { message: `a backup of ${key} is already running` },
      );
    this.running.add(key);
    const started = this.dateTime.nowMillis();
    try {
      // A pre-restore backup writes where the restore reads: that is the
      // takeover the collision check asks for.
      if (options.trigger !== "restore") await this.checkCollision(store, app);
      const instance = this.supervisor.instance(app);
      const appSecret = loadEnvFile(join(instance, ".env")).APP_SECRET;
      let result: BackupResult;
      try {
        result = await store.backup(
          app.name,
          app.env,
          this.instance(app),
          this.dataDir(app),
          {
            machineId: this.state.current.machineId,
            release: app.release,
            trigger: options.trigger,
            tag: options.tag,
            bay: this.info.version,
            appSecret,
          },
        );
      } catch (error) {
        await this.recordFailure(key, "backup", error as Error);
        throw error;
      }
      const record = this.record(
        result,
        options,
        app,
        this.dateTime.nowMillis() - started,
      );
      record.anomalies = BackupInventory.anomalies(app.backup?.last, record);
      if (record.anomalies.length)
        this.log.warn("A backup looks unlike the previous one", {
          app: key,
          anomalies: record.anomalies,
        });
      await this.patchBackup(key, (b) => {
        b.last = record;
        b.failure = undefined;
      });
      this.retries.delete(key);
      if (this.health.status !== "ok")
        this.health = {
          ...this.health,
          status: "ok",
          failures: 0,
          lastError: undefined,
        };
      const { pruned, suspended } = await this.prune(store, key);
      await this.refreshCatalog(store, key);
      this.emit("backup.completed", app, {
        key: record.key,
        trigger: record.trigger,
        tag: record.tag,
        release: record.release,
        rawBytes: record.rawBytes,
        storedBytes: record.storedBytes,
        durationMs: record.durationMs,
        files: result.files.length,
      });
      if (pruned.length)
        this.emit("backup.pruned", app, {
          count: pruned.length,
          keys: pruned.slice(0, 20),
        });
      if (record.anomalies.length)
        this.emit("backup.anomaly", app, {
          key: record.key,
          anomalies: record.anomalies,
        });
      this.refreshInventory();
      this.log.info("Backup stored", {
        app: key,
        key: result.key,
        raw: result.rawBytes,
        stored: result.storedBytes,
        pruned: pruned.length,
      });
      return { ...result, pruned, pruneSuspended: suspended };
    } finally {
      this.running.delete(key);
    }
  }

  /**
   * Another machine writing backups of an instance of the same name into
   * the same prefix would prune this one's, and this one its: refused,
   * unless this machine restored from its backups (and so took it over).
   */
  protected async checkCollision(store: BackupStore, app: AppRecord) {
    const ours = this.state.current.machineId;
    if (!ours || app.backup?.adopted) return;
    const latest = await store.latest(this.instance(app));
    if (!latest) return;
    const manifest = await store.manifest(latest.key).catch(() => undefined);
    if (manifest?.machineId && manifest.machineId !== ours)
      throw new BackupRefused(
        `${store.target.label}/${BackupStore.dbPrefix(this.instance(app))} holds backups another machine (${manifest.machineId}) writes: two machines backing up one instance name would prune each other's. Restore from them here first (bay apps restore ${AppStore.appKey(app.name, app.env)}), which hands the prefix to this machine, or give one of them another backup prefix`,
      );
  }

  protected record(
    result: BackupResult,
    options: { trigger: string; tag?: string },
    app: AppRecord,
    durationMs: number,
  ): BackupRecord {
    return {
      at: result.manifest.createdAt,
      key: result.key,
      trigger: options.trigger,
      tag: options.tag,
      release: app.release,
      rawBytes: result.rawBytes,
      storedBytes: result.storedBytes,
      durationMs,
      databases: result.manifest.files.slice(0, 20).map((f) => ({
        path: BackupInventory.clip(f.path),
        rawBytes: f.rawBytes,
        integrity: BackupInventory.clip(f.integrity),
        tables: f.tables,
        topTables: f.tableRows?.slice(0, 5),
      })),
    };
  }

  protected async recordFailure(key: string, stage: string, error: Error) {
    this.log.error("Backup failed", { app: key, stage, error });
    const app = await this.patchBackup(key, (b) => {
      b.failure = {
        at: this.dateTime.nowISOString(),
        stage,
        error: BackupInventory.clip(error.message),
        consecutive: (b.failure?.consecutive ?? 0) + 1,
      };
    }).catch(() => undefined);
    if (!app) return;
    this.emit("backup.failed", app, {
      stage,
      error: BackupInventory.clip(error.message),
      consecutive: app.backup?.failure?.consecutive ?? 1,
    });
    this.refreshInventory();
  }

  /**
   * Apply retention, unless the policy keeps everything or the app's
   * restore is pending: then the backups older than its empty database
   * are what a restore needs, and they stay.
   */
  protected async prune(
    store: BackupStore,
    key: string,
  ): Promise<{ pruned: string[]; suspended?: string }> {
    const app = this.app(key);
    const policy = this.effective(app);
    if (keepsEverything(policy)) return { pruned: [] };
    const pending = app.backup?.restorePending;
    if (pending)
      return {
        pruned: [],
        suspended: `restore pending since ${pending.since} (${pending.reason}): older backups are kept until \`bay apps restore ${key}\` or \`--dismiss\``,
      };
    try {
      const removed = await store.prune(
        this.instance(app),
        policy,
        (entryKey, objectKey) =>
          this.log.debug("Deferred pruning locked app backup", {
            app: key,
            key: entryKey,
            object: objectKey,
          }),
      );
      return { pruned: removed.map((e) => e.key) };
    } catch (error) {
      this.log.error("Retention failed after a backup", { app: key, error });
      return { pruned: [] };
    }
  }

  protected async refreshCatalog(store: BackupStore, key: string) {
    const app = this.app(key);
    const entries = await store.list(this.instance(app)).catch(() => undefined);
    if (!entries) return;
    await this.patchBackup(key, (b) => {
      b.catalog = {
        listedAt: this.dateTime.nowISOString(),
        count: entries.length,
        totalBytes: entries.reduce((n, e) => n + e.size, 0),
        newestAt: entries[0]?.at.toISOString(),
        oldestAt: entries.at(-1)?.at.toISOString(),
      };
    });
  }

  public async list(key: string) {
    const app = this.app(key);
    const store = this.requireTarget();
    const entries = await store.list(this.instance(app));
    return entries.map((e) => ({
      key: e.key,
      at: e.at.toISOString(),
      storedBytes: e.size,
      files: e.files,
      tag: e.tag,
    }));
  }

  /** What retention would keep and delete now, and why. */
  public async plan(key: string) {
    const app = this.app(key);
    const store = this.requireTarget();
    const policy = this.effective(app);
    const decisions = await store.plan(this.instance(app), policy);
    return {
      policy: policyLine(policy),
      prunes: !keepsEverything(policy) && !app.backup?.restorePending,
      backups: decisions.map((d) => ({
        key: d.entry.key,
        at: d.entry.at.toISOString(),
        keep: d.keep,
        reasons: d.reasons,
        incomplete: d.incomplete || undefined,
      })),
    };
  }

  // ------------------------------------------------------------- restore

  protected async resolveBackup(
    store: BackupStore,
    app: AppRecord,
    options: Pick<RestoreOptions, "key" | "at">,
  ): Promise<string> {
    const instance = this.instance(app);
    if (options.key) {
      try {
        return BackupStore.resolveKey(instance, options.key);
      } catch (error) {
        throw new BackupRefused((error as Error).message);
      }
    }
    let at: Date | undefined;
    if (options.at) {
      at = new Date(options.at);
      if (Number.isNaN(at.getTime()))
        throw new BackupRefused(
          `--at ${options.at}: give a date and time, such as 2026-12-15T03:00:00Z`,
        );
    }
    const latest = await store.latest(instance, at);
    if (!latest)
      throw new BackupRefused(
        at
          ? `no backup of ${AppStore.appKey(app.name, app.env)} at or before ${at.toISOString()}`
          : `no backup of ${AppStore.appKey(app.name, app.env)} in ${store.target.label}`,
      );
    return latest.key;
  }

  /**
   * Put a backup back. A dry run downloads and checks it (checksums,
   * signature, integrity) and changes nothing. A real one takes a
   * pre-restore backup of what is live, stops the app, installs every
   * database of the backup (all or none), settles the APP_SECRET, and
   * starts the app again.
   */
  public restore(key: string, options: RestoreOptions) {
    return this.ledger.run(`restore ${key}`, () =>
      this.restoreBackup(key, options),
    );
  }

  protected async restoreBackup(key: string, options: RestoreOptions) {
    const app = this.app(key);
    const refusal = this.backsUp(app);
    if (refusal) throw new BackupRefused(refusal);
    const store = this.requireTarget();
    const backupKey = await this.resolveBackup(store, app, options);
    if (options.dryRun) {
      const { fetched, cleanup } = await store.fetch(backupKey);
      cleanup();
      return {
        dryRun: true,
        key: backupKey,
        createdAt: fetched.manifest.createdAt,
        files: fetched.files.map((f) => ({
          path: f.path,
          integrity: f.inspection.integrity,
          tables: f.inspection.tables,
        })),
        appSecret: fetched.appSecretStatus,
        from: fetched.manifest.machineId,
      };
    }
    const release = this.supervisor.claim(key, "restore");
    try {
      const { fetched, cleanup } = await store.fetch(backupKey);
      try {
        let preRestoreKey: string | undefined;
        if (discoverSqlite(this.dataDir(app)).files.length) {
          try {
            preRestoreKey = (
              await this.backup(key, {
                trigger: "restore",
                tag: TAG_PRE_RESTORE,
              })
            ).key;
          } catch (error) {
            if (error instanceof BackupRefused) throw error;
            throw new AlephaError(
              `the pre-restore backup of the live database failed, so nothing was restored: ${(error as Error).message}`,
            );
          }
        }
        const wasRunning = !app.stopped && (await this.supervisor.running(app));
        const hold = this.supervisor.hold(key);
        try {
          if (wasRunning) await this.supervisor.stop(app);
          const installed = BackupStore.installBundle(
            fetched,
            this.dataDir(app),
          );
          const secret = await this.settleSecret(app, fetched, {
            withKey: options.withKey,
          });
          await this.patchBackup(key, (b) => {
            b.restorePending = undefined;
            b.lastRestore = {
              at: this.dateTime.nowISOString(),
              key: backupKey,
              trigger: options.trigger,
              reason: options.reason
                ? BackupInventory.clip(options.reason)
                : undefined,
              preRestoreKey,
              appSecret: secret.outcome,
            };
            if (
              fetched.manifest.machineId &&
              fetched.manifest.machineId !== this.state.current.machineId
            )
              b.adopted = true;
          });
          if (wasRunning) await this.supervisor.start(this.app(key));
          this.emit("restore.completed", app, {
            key: backupKey,
            trigger: options.trigger,
            reason: options.reason
              ? BackupInventory.clip(options.reason)
              : undefined,
            preRestoreKey,
            appSecret: secret.outcome,
          });
          this.refreshInventory();
          this.log.warn("Database restored", {
            app: key,
            key: backupKey,
            reason: options.reason,
            appSecret: secret.outcome,
          });
          return {
            key: backupKey,
            createdAt: fetched.manifest.createdAt,
            files: fetched.files.map((f) => f.path),
            untouched: installed.untouched,
            preRestoreKey,
            appSecret: secret.outcome,
            note: secret.note,
            warning: secret.warning,
            notRestored: ["storage/ (uploaded files)"],
          };
        } finally {
          hold();
        }
      } finally {
        cleanup();
      }
    } finally {
      release();
    }
  }

  /**
   * What happens to the APP_SECRET on a restore: a backup's key comes
   * back with its data when the instance has none, a fresh one minted at
   * this deploy, one it ran on while its restore was pending, or when the
   * operator asks (`--with-key`). Otherwise the current key stays, with a
   * warning when it is not the one the data was sealed with.
   */
  protected async settleSecret(
    app: AppRecord,
    fetched: Fetched,
    options: { withKey?: boolean; fresh?: boolean },
  ): Promise<{ outcome: string; note?: string; warning?: string }> {
    const key = AppStore.appKey(app.name, app.env);
    if (fetched.appSecretStatus === "absent")
      return {
        outcome: "absent",
        note: `the backup carries no APP_SECRET: ${key} keeps its current key`,
      };
    if (fetched.appSecretStatus === "missing")
      return {
        outcome: "missing",
        note: `the backup's APP_SECRET object is missing: ${key} keeps its current key`,
      };
    const sameInstance =
      fetched.manifest.app === app.name && fetched.manifest.env === app.env;
    if (!sameInstance)
      return {
        outcome: "not-moved",
        note: `a backup of another instance never brings its APP_SECRET: ${key} keeps its own key`,
      };
    const envPath = join(this.supervisor.instance(app), ".env");
    const env = loadEnvFile(envPath);
    const current = env.APP_SECRET;
    const snapshotKey = fetched.appSecret!;
    const replace =
      !current ||
      options.fresh ||
      options.withKey ||
      Boolean(app.backup?.restorePending);
    if (replace) {
      env.APP_SECRET = snapshotKey;
      writeEnvFile(envPath, env);
      this.hostChanges.notify("app-secret-restored");
      await this.store
        .patch(key, (a) => {
          a.secretSource = "backup";
        })
        .catch(() => {});
      return {
        outcome: "restored",
        note: options.withKey
          ? "APP_SECRET restored from the backup (--with-key): every session signed before is signed out"
          : "APP_SECRET restored from the backup, with the data it sealed",
      };
    }
    return {
      outcome: "kept",
      warning:
        BackupStore.sha256Hex(current) === BackupStore.sha256Hex(snapshotKey)
          ? undefined
          : `${key} keeps its current APP_SECRET, which is not the one this backup's data was sealed with: MFA enrolled under the backup's key will not open, and links it signed will not verify. \`bay apps restore ${key} --key <this backup> --with-key\` restores the backup's key with its data, and signs every current session out`,
    };
  }

  /**
   * A first deploy on an empty database: restore the newest backup taken
   * before it. When there is none the app starts empty; when the target
   * cannot say, it starts empty too, but the schedule and the pruning wait
   * until someone restores or dismisses, so the last good backup stays
   * the newest. Returns what the deploy reports.
   */
  public async autoRestore(
    key: string,
    deployStart: Date,
    secretFresh: boolean,
  ): Promise<Record<string, unknown>> {
    const app = this.app(key);
    if (this.backsUp(app)) return {};
    const store = this.target();
    if (!store) return { database: "empty (no backup target configured)" };
    const cutoff = new Date(
      Math.floor(deployStart.getTime() / 1000) * 1000 - 1,
    );
    let latest: string | undefined;
    try {
      latest = (await store.latest(this.instance(app), cutoff))?.key;
    } catch (error) {
      return this.startEmptyUnchecked(
        key,
        `the backup target did not answer: ${(error as Error).message}`,
      );
    }
    if (!latest) return { database: "empty (no backup found)" };
    let fetched: Fetched;
    let cleanup: () => void;
    try {
      ({ fetched, cleanup } = await store.fetch(latest));
    } catch (error) {
      return this.startEmptyUnchecked(
        key,
        `restore failed: ${(error as Error).message}`,
      );
    }
    try {
      BackupStore.installBundle(fetched, this.dataDir(app));
      const secret = await this.settleSecret(app, fetched, {
        fresh: secretFresh,
      });
      await this.patchBackup(key, (b) => {
        b.restorePending = undefined;
        b.lastRestore = {
          at: this.dateTime.nowISOString(),
          key: latest,
          trigger: "deploy",
          reason: "empty database on deploy, newest backup restored",
          appSecret: secret.outcome,
        };
        if (
          fetched.manifest.machineId &&
          fetched.manifest.machineId !== this.state.current.machineId
        )
          b.adopted = true;
      });
      this.log.info("Database restored on its first deploy", {
        app: key,
        key: latest,
        appSecret: secret.outcome,
      });
      return {
        database: `restored from ${latest}`,
        restoredAt: fetched.manifest.createdAt,
        files: fetched.files.map((f) => f.path),
        appSecret: secret.outcome,
        notRestored: ["storage/ (uploaded files)"],
      };
    } catch (error) {
      if (error instanceof NotRolledBackError) throw error;
      return this.startEmptyUnchecked(
        key,
        `install failed: ${(error as Error).message}`,
      );
    } finally {
      cleanup();
    }
  }

  protected async startEmptyUnchecked(key: string, reason: string) {
    this.log.warn(
      "An app starts on an EMPTY database its backups were not checked for; its scheduled backups and pruning wait for `bay apps restore` or `--dismiss`",
      { app: key, reason },
    );
    const app = await this.patchBackup(key, (b) => {
      b.restorePending = {
        since: this.dateTime.nowISOString(),
        reason: BackupInventory.clip(reason),
      };
    });
    this.emit("restore.pending", app, {
      reason: BackupInventory.clip(reason),
    });
    return {
      database: `empty (${reason})`,
      restorePending: true,
      warning: `${key} started on an EMPTY database: no backup was restored (${reason}). Scheduled backups wait and old backups are kept: run \`bay apps restore ${key}\` to bring the newest back, or \`bay apps restore ${key} --dismiss\` to keep this database`,
    };
  }

  /** Keep the database the app started with: the schedule and pruning resume. */
  public async dismiss(key: string): Promise<{ dismissed: boolean }> {
    const app = this.app(key);
    const pending = app.backup?.restorePending;
    if (!pending) return { dismissed: false };
    await this.patchBackup(key, (b) => {
      b.restorePending = undefined;
    });
    this.emit("restore.dismissed", app, {
      since: pending.since,
      reason: pending.reason,
    });
    this.log.warn("Pending restore dismissed; retention resumes", { app: key });
    return { dismissed: true };
  }

  /** A pre-deploy backup, when the policy asks for one and there is a database. */
  public async beforeDeploy(key: string): Promise<string | undefined> {
    const app = this.store.get(key);
    if (!app || this.backsUp(app) || !this.target()) return undefined;
    if (!this.effective(app).onDeploy || app.backup?.restorePending)
      return undefined;
    if (!discoverSqlite(this.dataDir(app)).files.length) return undefined;
    return (
      await this.backup(key, { trigger: "pre-deploy", tag: TAG_PRE_DEPLOY })
    ).key;
  }

  // ------------------------------------------------------------ schedule

  /** One minute of the scheduler: probe, due backups, due restore tests. */
  public async tick(now = this.dateTime.now().toDate()): Promise<void> {
    if (!this.config.current.apps.enabled || !this.target()) {
      this.health = { status: "unconfigured", failures: 0 };
      return;
    }
    if (now.getTime() - this.probedAt >= Backups.PROBE_EVERY_MILLIS) {
      this.probedAt = now.getTime();
      await this.probe();
    }
    for (const app of this.store.list()) {
      const key = AppStore.appKey(app.name, app.env);
      if (AppStore.isComposeMember(app)) {
        const dumps = this.serviceDumps.current();
        if (!app.stackBackup || !dumps || !app.stack || !app.service) continue;
        if (dumps.isStopped?.(app.stack, app.env)) continue;
        const policy = this.effective(app);
        const retry = this.retries.get(key);
        if (retry && now.getTime() < retry.at) continue;
        const last = app.backup?.last
          ? new Date(app.backup.last.at)
          : undefined;
        if (isDue(policy, last, now)) {
          try {
            await dumps.backup(app.stack, app.env, app.service, {
              trigger: "schedule",
            });
            this.retries.delete(key);
          } catch (error) {
            if (error instanceof ControlRefusal) continue;
            const failures = (retry?.failures ?? 0) + 1;
            const wait =
              failures <= 1 ? 60_000 : failures === 2 ? 300_000 : 900_000;
            this.retries.set(key, { failures, at: now.getTime() + wait });
          }
          continue;
        }
        const hook = app.stackBackup as { command?: string; restore?: string };
        const canVerify = !hook.command || Boolean(hook.restore);
        const verified = app.backup?.lastVerify
          ? new Date(app.backup.lastVerify.at).getTime()
          : 0;
        if (
          canVerify &&
          policy.verifyEvery &&
          app.backup?.last &&
          now.getTime() - verified >= policy.verifyEvery
        ) {
          await dumps.verify?.(app.stack, app.env, app.service).catch(() => {});
        }
        continue;
      }
      if (this.backsUp(app) || app.backup?.restorePending) continue;
      const policy = this.effective(app);
      const retry = this.retries.get(key);
      if (retry && now.getTime() < retry.at) continue;
      const last = app.backup?.last ? new Date(app.backup.last.at) : undefined;
      if (isDue(policy, last, now)) {
        if (!discoverSqlite(this.dataDir(app)).files.length) continue;
        try {
          await this.backup(key, { trigger: "schedule" });
        } catch (error) {
          if (error instanceof ControlRefusal) continue;
          const failures = (retry?.failures ?? 0) + 1;
          const wait =
            failures <= 1 ? 60_000 : failures === 2 ? 300_000 : 900_000;
          this.retries.set(key, { failures, at: now.getTime() + wait });
        }
        continue;
      }
      const verified = app.backup?.lastVerify
        ? new Date(app.backup.lastVerify.at).getTime()
        : 0;
      if (
        policy.verifyEvery &&
        app.backup?.last &&
        now.getTime() - verified >= policy.verifyEvery
      )
        await this.verify(key).catch(() => {});
    }
    await this.hostBackupTick?.(now);
  }

  /**
   * The restore test: a backup downloaded and checked, nothing installed.
   * The newest, or the one `key` names, or the newest at or before `at`.
   */
  public async verify(
    key: string,
    options: Pick<RestoreOptions, "key" | "at"> = {},
  ) {
    const app = this.app(key);
    const store = this.requireTarget();
    const backupKey = await this.resolveBackup(store, app, options);
    const at = this.dateTime.nowISOString();
    try {
      const { cleanup } = await store.fetch(backupKey);
      cleanup();
      await this.patchBackup(key, (b) => {
        b.lastVerify = { at, key: backupKey, ok: true };
      });
      this.emit("verify.passed", app, { key: backupKey });
      this.refreshInventory();
      return { key: backupKey, ok: true };
    } catch (error) {
      this.emit("verify.failed", app, {
        key: backupKey,
        error: BackupInventory.clip((error as Error).message),
      });
      await this.patchBackup(key, (b) => {
        b.lastVerify = {
          at,
          key: backupKey,
          ok: false,
          error: BackupInventory.clip((error as Error).message),
        };
      });
      this.refreshInventory();
      this.log.error("A restore test failed", {
        app: key,
        key: backupKey,
        error,
      });
      throw error;
    }
  }

  public status(key: string) {
    const app = this.app(key);
    const policy = this.effective(app);
    return {
      app: key,
      target: this.health,
      policy: policyLine(policy),
      effective: policy,
      ...app.backup,
      notBackedUp: this.backupInventory.notCovered(app),
    };
  }

  /** For the machine inventory: the target's health. */
  public inventoryPart() {
    return { target: this.health };
  }

  /**
   * One app or stack service's backups for the machine inventory's `apps`
   * list (#Q5104, #Q5486).
   */
  public inventoryFields(
    app: AppRecord,
    now = this.dateTime.now().toDate(),
  ): InventoryBackupFields {
    return this.backupInventory.fields(app, {
      policy: this.effective(app),
      configured: Boolean(this.target()),
      health: this.health,
      excluded: Boolean(this.backsUp(app)),
      now,
    });
  }

  /**
   * Report a stack service backup or restore-test outcome to Lore and push a
   * fresh inventory so the Backups tab and dashboard tile update immediately
   * (#Q5486).
   */
  public reportServiceEvent(
    app: AppRecord,
    kind: string,
    data: Record<string, unknown>,
  ): void {
    this.emit(kind, app, data);
    this.refreshInventory();
  }

  /**
   * Tell Lore something happened to an app's backups.
   */
  protected emit(
    kind: string,
    app: AppRecord | undefined,
    data: Record<string, unknown>,
  ): void {
    const fields = Object.fromEntries(
      Object.entries(data).filter(([, value]) => value !== undefined),
    );
    this.link.send({
      type: "event",
      id: crypto.randomUUID(),
      kind,
      at: this.dateTime.nowISOString(),
      data: app ? { app: app.name, env: app.env, ...fields } : fields,
    });
  }

  /** Send the inventory again, so Lore sees a backup's outcome now. */
  protected refreshInventory(): void {
    if (!this.link.connected) return;
    void this.inventory
      .send()
      .catch((error) =>
        this.log.warn("Could not send the inventory", { error }),
      );
  }
}
