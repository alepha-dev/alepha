import { AlephaError, $inject } from "alepha";

import { StateStore } from "../config/StateStore.ts";
import { DockerClient } from "./DockerClient.ts";

/** One container serving an app: its index from 1, its loopback port, its name. */
export interface ReplicaRecord {
  index: number;
  /** Where it is published on the host's loopback: what the proxy dials. */
  port: number;
  container: string;
}

/** The two slots a blue/green deploy alternates between. */
export type ReplicaSlot = "blue" | "green";

/**
 * One app instance as Bay records it, under `apps` in state.json, keyed
 * `name/env`: the key every command, route and log line speaks. On disk the
 * instance is ONE path segment, `<name>-<env>`.
 */
export interface AppRecord {
  name: string;
  env: string;
  domains: string[];
  release: string;
  /** The port the app listens on inside its container (SERVER_PORT). */
  port: number;
  /** Its first replica's loopback port: what a single-target caller dials. */
  hostPort?: number;
  /** The containers serving it, one per replica; none before its first start. */
  replicas?: ReplicaRecord[];
  /** How many replicas it runs: declared at deploy, by `x-lore.replicas`, or by a scale. Default 1. */
  replicaCount?: number;
  /** The blue/green slot its replicas run in. */
  slot?: ReplicaSlot;
  /** "image" for an app shipped as a container image instead of an archive. */
  runtime: "node" | "bun" | "static" | "image";
  runtimeVersion?: string;
  entry?: string;
  static: boolean;
  /** The image it runs on: as last started for an archive, the app itself (by digest) for an image app. */
  image?: string;
  /** An image app's port inside its image. */
  containerPort?: number;
  /** What proved an image app ready: "path /x", "image healthcheck" or "http". */
  healthCheck?: string;
  /** Stopped on purpose: a reboot and a Bay restart leave it down. */
  stopped?: boolean;
  memoryBytes?: number;
  pidsLimit?: number;
  /** Hardening an operator relaxed: "writable-rootfs", "capabilities". */
  relaxed?: string[];
  /** The uid its container runs as when Bay is root, allocated once. */
  uid?: number;
  /** A path answering 2xx when the app is ready, else the port is probed. */
  healthPath?: string;
  /** Where its APP_SECRET came from in its last deploy. */
  secretSource?: string;
  databasePath?: string;
  crons?: number;
  deployedAt?: string;
  /** When it last answered a visitor (a status under 400), flushed by the proxy. */
  lastRequestAt?: string;
  /** "s3" once `bay apps storage migrate` moved its uploads to the storage bucket. */
  storageBackend?: "s3";
  /** Its backups, as the backups module records them. */
  backup?: AppBackupState;
  /** A stack member (`<stack>.<service>`): the stack it belongs to. */
  stack?: string;
  /** Its service in the stack's compose file. */
  service?: string;
  /** "service": Compose runs it, Bay only routes to it. "app": Bay runs it. */
  serviceKind?: "app" | "service";
  /** An app service's `x-lore.app`: kept across every deploy into it. */
  stackApp?: string;
  /**
   * An app service's `x-lore.replicas`, when its compose file declares one:
   * the count the file sets, which a deploy into the member does not change.
   */
  stackReplicas?: number;
  /** An app service's `x-lore.runtime`: the image it runs on. */
  runtimeImage?: string;
  /** A Compose service's `x-lore.backup`. */
  stackBackup?: Record<string, unknown>;
}

/** What Bay knows of an app's backups, under its record in state.json. */
export interface AppBackupState {
  last?: BackupRecord;
  failure?: { at: string; stage: string; error: string; consecutive: number };
  /** Scheduled backups paused: it started on an empty database its backups were not restored into. */
  restorePending?: { since: string; reason: string };
  lastRestore?: {
    at: string;
    key: string;
    trigger: string;
    reason?: string;
    preRestoreKey?: string;
    appSecret?: string;
  };
  lastVerify?: {
    at: string;
    key: string;
    ok: boolean;
    error?: string;
    durationMs?: number;
    counts?: {
      tables: number;
      foreignKeys?: number;
      indexes?: number;
      sequences?: number;
    };
  };
  catalog?: {
    listedAt: string;
    count: number;
    totalBytes: number;
    oldestAt?: string;
    newestAt?: string;
  };
  /** The policy the app declares at deploy: the `app` layer. */
  declared?: Record<string, unknown>;
  /** The policy an operator set: the `operator` layer. */
  operator?: Record<string, unknown>;
  /**
   * Restored from another machine's backup: its prefix is this machine's
   * from now on, so the collision probe lets it write there.
   */
  adopted?: boolean;
}

export interface BackupRecord {
  at: string;
  key: string;
  trigger: string;
  tag?: string;
  release?: string;
  rawBytes: number;
  storedBytes: number;
  durationMs: number;
  databases: Array<{
    path: string;
    rawBytes: number;
    integrity: string;
    tables: number;
    topTables?: Array<{ table: string; rows: number }>;
  }>;
  anomalies?: string[];
}

/**
 * The apps this Bay runs. A change is written to state.json at once, and
 * every listener (the proxy) hears it.
 */
export class AppStore {
  /** How many replicas an app may run. */
  public static readonly MAX_REPLICAS = 32;
  public static readonly FIRST_APP_UID = 61000;

  /** A stack service Compose runs: Bay routes to it and never starts it. */
  public static isComposeMember(app: AppRecord): boolean {
    return app.serviceKind === "service";
  }

  /** A stack environment's Compose project: `umami` in `staging` is `umami-staging`. */
  public static stackProject(stack: string, env: string): string {
    return `${stack}-${env}`;
  }

  public static appKey(name: string, env: string): string {
    return `${name}/${env}`;
  }

  public static instanceSegment(name: string, env: string): string {
    return `${name}-${env}`;
  }

  /** The domains an app answers on, canonical first. */
  public static domainOf(app: AppRecord): string | undefined {
    return app.domains[0];
  }

  public static upstreamPort(app: AppRecord): number {
    return app.replicas?.[0]?.port || app.hostPort || app.port;
  }

  /** The replica count an app runs at: 1 unless declared or scaled. */
  public static replicaCountOf(app: AppRecord): number {
    return app.replicaCount ?? 1;
  }

  /** A replica count Bay runs: an integer from 1 to {@link AppStore.MAX_REPLICAS}. */
  public static checkReplicaCount(n: unknown, what = "replicas"): number {
    if (
      typeof n !== "number" ||
      !Number.isInteger(n) ||
      n < 1 ||
      n > AppStore.MAX_REPLICAS
    )
      throw new AlephaError(
        `${what} must be an integer from 1 to ${AppStore.MAX_REPLICAS}, not ${String(n)}`,
      );
    return n;
  }

  /** Why an app whose SQLite Bay manages runs one replica. */
  public static sqliteRefusal(key: string, n: number): string {
    return `${key} cannot run ${n} replicas: Bay manages its SQLite database, which one process at a time writes. Put Postgres in the stack and give the app its DATABASE_URL (and REDIS_URL for shared cache, locks and sessions), then scale it`;
  }

  /** `bay-<name>-<env>-<slot>-<idx>`: one replica's container. */
  public static replicaContainer(
    key: string,
    slot: ReplicaSlot,
    index: number,
  ): string {
    return `${DockerClient.containerName(key)}-${slot}-${index}`;
  }

  /**
   * A record written before replicas existed (one `hostPort`, one container
   * named for the instance) read as one replica, in place: the next write
   * persists it. A static site, and an app service before its first deploy,
   * have none.
   */
  public static migrateReplicas(key: string, app: AppRecord): AppRecord {
    if (app.replicas || app.static) return app;
    const port = app.hostPort;
    if (!port) return app;
    app.replicas = [
      { index: 1, port, container: DockerClient.containerName(key) },
    ];
    return app;
  }

  protected readonly state = $inject(StateStore);
  protected readonly listeners = new Set<() => void>();
  protected readonly pendingUids = new Map<string, Promise<number>>();

  public onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  public list(): AppRecord[] {
    return Object.entries(
      this.state.current.apps as unknown as Record<string, AppRecord>,
    )
      .map(([key, app]) => AppStore.migrateReplicas(key, app))
      .sort((a, b) =>
        AppStore.appKey(a.name, a.env).localeCompare(
          AppStore.appKey(b.name, b.env),
        ),
      );
  }

  public get(key: string): AppRecord | undefined {
    const app = (
      this.state.current.apps as unknown as Record<string, AppRecord>
    )[key];
    return app ? AppStore.migrateReplicas(key, app) : undefined;
  }

  public async upsert(app: AppRecord): Promise<void> {
    await this.state.update((state) => {
      state.apps[AppStore.appKey(app.name, app.env)] = { ...app } as any;
    });
    this.emit();
  }

  /** Change one record in place; a key Bay does not hold is refused. */
  public async patch(
    key: string,
    change: (app: AppRecord) => void,
  ): Promise<AppRecord> {
    let next: AppRecord | undefined;
    await this.state.update((state) => {
      const app = state.apps[key] as unknown as AppRecord | undefined;
      if (!app) return;
      AppStore.migrateReplicas(key, app);
      change(app);
      next = { ...app };
    });
    if (!next) throw new AlephaError(`no app ${key} on this Bay`);
    this.emit();
    return next;
  }

  public async remove(key: string): Promise<void> {
    await this.state.update((state) => {
      delete state.apps[key];
    });
    this.emit();
  }

  /** The app another instance has claimed `domain` for, if any. */
  public claimedBy(domain: string): string | undefined {
    const host = domain.toLowerCase();
    const owner = this.list().find((a) =>
      a.domains.some((d) => d.toLowerCase() === host),
    );
    return owner ? AppStore.appKey(owner.name, owner.env) : undefined;
  }

  public usedPorts(): Set<number> {
    const used = new Set<number>();
    for (const app of this.list()) {
      if (app.port) used.add(app.port);
      if (app.hostPort) used.add(app.hostPort);
      for (const r of app.replicas ?? []) used.add(r.port);
    }
    return used;
  }

  /** The app's uid, allocated once and kept: above every uid already given out. */
  public ensureUid(key: string): Promise<number> {
    const pending = this.pendingUids.get(key);
    if (pending) return pending;
    const existing = this.get(key)?.uid;
    if (existing) return Promise.resolve(existing);
    const work = (async () => {
      let uid: number | undefined;
      let changed = false;
      let missing = false;
      await this.state.update((state) => {
        const apps = state.apps as unknown as Record<string, AppRecord>;
        const app = apps[key];
        if (!app) {
          missing = true;
          return;
        }
        if (app.uid) {
          uid = app.uid;
          return;
        }
        const taken = Object.values(apps).map((a) => a.uid ?? 0);
        uid = Math.max(AppStore.FIRST_APP_UID - 1, ...taken) + 1;
        app.uid = uid;
        changed = true;
      });
      if (missing || uid === undefined) {
        throw new AlephaError(`no app ${key} on this Bay`);
      }
      if (changed) this.emit();
      return uid;
    })();
    this.pendingUids.set(key, work);
    void work
      .catch(() => {})
      .finally(() => {
        if (this.pendingUids.get(key) === work) this.pendingUids.delete(key);
      });
    return work;
  }

  protected emit(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {}
    }
  }
}
