import { $inject } from "alepha";

import { StateStore } from "../config/StateStore.ts";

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
  /** Where its container is published on the host's loopback: what the proxy dials. */
  hostPort?: number;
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
  /** An app service's `x-lore.runtime`: the image it runs on. */
  runtimeImage?: string;
  /** A Compose service's `x-lore.backup`. */
  stackBackup?: Record<string, unknown>;
}

/** A stack service Compose runs: Bay routes to it and never starts it. */
export const isComposeMember = (app: AppRecord): boolean =>
  app.serviceKind === "service";

/** A stack environment's Compose project: `umami` in `staging` is `umami-staging`. */
export const stackProject = (stack: string, env: string): string =>
  `${stack}-${env}`;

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
  lastVerify?: { at: string; key: string; ok: boolean; error?: string };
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

export const FIRST_APP_UID = 61000;

export const appKey = (name: string, env: string): string => `${name}/${env}`;
export const instanceSegment = (name: string, env: string): string =>
  `${name}-${env}`;

/** The domains an app answers on, canonical first. */
export const domainOf = (app: AppRecord): string | undefined => app.domains[0];

export const upstreamPort = (app: AppRecord): number =>
  app.hostPort || app.port;

/**
 * The apps this Bay runs. A change is written to state.json at once, and
 * every listener (the proxy) hears it.
 */
export class AppStore {
  protected readonly state = $inject(StateStore);
  protected readonly listeners = new Set<() => void>();

  public onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  public list(): AppRecord[] {
    return Object.values(
      this.state.current.apps as unknown as Record<string, AppRecord>,
    ).sort((a, b) =>
      appKey(a.name, a.env).localeCompare(appKey(b.name, b.env)),
    );
  }

  public get(key: string): AppRecord | undefined {
    return (this.state.current.apps as unknown as Record<string, AppRecord>)[
      key
    ];
  }

  public async upsert(app: AppRecord): Promise<void> {
    await this.state.update((state) => {
      state.apps[appKey(app.name, app.env)] = { ...app } as any;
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
      change(app);
      next = { ...app };
    });
    if (!next) throw new Error(`no app ${key} on this Bay`);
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
    return owner ? appKey(owner.name, owner.env) : undefined;
  }

  public usedPorts(): Set<number> {
    const used = new Set<number>();
    for (const app of this.list()) {
      if (app.port) used.add(app.port);
      if (app.hostPort) used.add(app.hostPort);
    }
    return used;
  }

  /** The app's uid, allocated once and kept: above every uid already given out. */
  public async ensureUid(key: string): Promise<number> {
    const app = this.get(key);
    if (app?.uid) return app.uid;
    const taken = this.list().map((a) => a.uid ?? 0);
    const uid = Math.max(FIRST_APP_UID - 1, ...taken) + 1;
    await this.patch(key, (a) => {
      a.uid = uid;
    });
    return uid;
  }

  protected emit(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {}
    }
  }
}
