import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";

import {
  type AppBackupState,
  type AppRecord,
  AppStore,
  type BackupRecord,
} from "../apps/AppStore.ts";
import { ConfigStore } from "../config/ConfigStore.ts";
import {
  type EffectivePolicy,
  isStale,
  nextBackupAt,
  retentionWords,
  scheduleWords,
} from "../helpers/policy.ts";

export interface TargetHealth {
  status: "unknown" | "unconfigured" | "ok" | "degraded" | "down";
  label?: string;
  since?: string;
  lastProbeAt?: string;
  lastError?: string;
  failures: number;
}

/**
 * An app's backups as the machine inventory reports them (#Q5104): the
 * flat fields and the `backup` block a Go Bay host reports per instance
 * (Lore's `hostInventoryAppSchema` and `hostInventoryBackupSchema`), so
 * Lore reads a machine copy's backups the way it reads a host's.
 */
export interface InventoryBackupFields {
  /** Whether Bay owns a database for the app, so backs it up at all. */
  backups: boolean;
  lastBackupAt?: string;
  backupStale?: boolean;
  lastBackupError?: string;
  backup?: {
    /** Worst first: unconfigured, restore-pending, off, failing, never, stale, ok. */
    state: string;
    policy: {
      enabled: boolean;
      schedule: string;
      retention: string;
      everySeconds?: number;
      timezone?: string;
      onDeploy: boolean;
      prune?: string;
      verifyEverySeconds?: number;
      sources?: Record<string, string>;
    };
    target?: {
      status: string;
      since?: string;
      lastProbeAt?: string;
      lastError?: string;
      bucket?: string;
    };
    nextAt?: string;
    last?: {
      at: string;
      key: string;
      kind?: "postgres" | "sqlite" | "command";
      trigger?: string;
      tag?: string;
      release?: string;
      rawBytes?: number;
      storedBytes?: number;
      durationMs?: number;
      files?: number;
      databases?: Array<{
        path: string;
        rawBytes: number;
        integrity?: string;
        tables: number;
        topTables?: Array<{ table: string; rows: number }>;
      }>;
      anomalies?: string[];
    };
    failure?: {
      at: string;
      stage?: string;
      message: string;
      consecutive: number;
    };
    catalog?: AppBackupState["catalog"];
    verify?: {
      at: string;
      key?: string;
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
    restore?: {
      at: string;
      key?: string;
      reason?: string;
      trigger?: string;
      status: string;
      preRestoreKey?: string;
    };
    restorePending?: { since: string; reason?: string };
    notCovered?: string[];
  };
}

/**
 * Formats backup health, per-app inventory blocks, and backup anomaly reports
 * for Lore's host inventory.
 */
export class BackupInventory {
  protected static readonly SHRINK_FLOOR = 64 * 1024;
  protected static readonly MAX_TEXT = 500;

  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly config = $inject(ConfigStore);

  public static clip(s: string): string {
    return s.length <= BackupInventory.MAX_TEXT
      ? s
      : `${s.slice(0, BackupInventory.MAX_TEXT - 1)}...`;
  }

  /**
   * What changed for the worse since the previous backup: a database gone,
   * one shrunk by half or more, a table emptied, an integrity failure.
   */
  public static anomalies(
    prev: BackupRecord | undefined,
    cur: BackupRecord,
  ): string[] {
    if (!prev?.databases?.length) return [];
    const out: string[] = [];
    const now = new Map(cur.databases.map((d) => [d.path, d]));
    for (const before of prev.databases) {
      const after = now.get(before.path);
      if (!after) {
        if (cur.databases.length < 20)
          out.push(`database ${before.path} is gone since the previous backup`);
        continue;
      }
      if (
        before.rawBytes >= BackupInventory.SHRINK_FLOOR &&
        after.rawBytes * 2 <= before.rawBytes
      )
        out.push(
          `database ${before.path} shrank from ${before.rawBytes} to ${after.rawBytes} bytes`,
        );
      const rows = new Map(
        (after.topTables ?? []).map((t) => [t.table, t.rows]),
      );
      for (const t of before.topTables ?? [])
        if (t.rows > 0 && rows.get(t.table) === 0)
          out.push(
            `table ${t.table} of ${before.path} is now empty (had ${t.rows} rows)`,
          );
      if (after.integrity && after.integrity !== "ok")
        out.push(
          BackupInventory.clip(
            `database ${after.path} integrity: ${after.integrity}`,
          ),
        );
    }
    return out.slice(0, 10);
  }

  /** What a backup of the app or stack service deliberately leaves out. */
  public notCovered(app: AppRecord): string[] {
    if (AppStore.isComposeMember(app)) {
      const hook = app.stackBackup as { sqlite?: string } | undefined;
      const label = app.service ?? app.name;
      return [
        BackupInventory.clip(
          hook?.sqlite
            ? `files beside ${hook.sqlite} in the volumes of ${label}`
            : `files in the volumes of ${label} (the hook dumps its database, not its disk)`,
        ),
      ];
    }
    const out: string[] = [];
    if (!this.config.current.apps.backup.hostRecipient) {
      out.push(".env (secrets)");
    }
    out.push(
      app.storageBackend === "s3"
        ? "storage/ (uploads live in the storage bucket: durable, but not point-in-time; turn on the bucket's versioning)"
        : "storage/ (uploads live only on this machine's disk: `bay apps storage migrate` puts them in a bucket)",
    );
    return out;
  }

  /**
   * One app or stack service's backups for the machine inventory's `apps`
   * list (#Q5104, #Q5486).
   */
  public fields(
    app: AppRecord,
    context: {
      policy: EffectivePolicy;
      configured: boolean;
      health: TargetHealth;
      excluded: boolean;
      now?: Date;
    },
  ): InventoryBackupFields {
    const compose = AppStore.isComposeMember(app);
    if (compose ? !app.stackBackup : context.excluded)
      return { backups: false };
    const now = context.now ?? this.dateTime.now().toDate();
    const b = app.backup ?? {};
    const { policy, configured, health } = context;
    const lastAt = b.last ? new Date(b.last.at) : undefined;
    const stale = isStale(policy, lastAt, now);
    const next = configured ? nextBackupAt(policy, lastAt, now) : undefined;
    const verifyFailed = b.lastVerify !== undefined && !b.lastVerify.ok;
    const state = !configured
      ? "unconfigured"
      : b.restorePending
        ? "restore-pending"
        : !policy.enabled
          ? "off"
          : b.failure || verifyFailed
            ? "failing"
            : !b.last
              ? "never"
              : stale
                ? "stale"
                : "ok";
    const sources = Object.fromEntries(
      Object.entries(policy.sources).map(([field, layer]) => [
        field,
        layer === "built-in" ? "builtin" : layer,
      ]),
    );
    const hook = app.stackBackup as
      | { postgres?: unknown; sqlite?: unknown; command?: unknown }
      | undefined;
    const kind =
      compose && hook
        ? "postgres" in hook
          ? "postgres"
          : "sqlite" in hook
            ? "sqlite"
            : "command"
        : undefined;
    const errorText =
      b.failure?.error ??
      (verifyFailed
        ? (b.lastVerify?.error ?? "restore test failed")
        : undefined);
    const clip = (text: string) => BackupInventory.clip(text);
    return {
      backups: true,
      ...(b.last ? { lastBackupAt: b.last.at } : {}),
      ...(b.last && stale ? { backupStale: true } : {}),
      ...(errorText ? { lastBackupError: errorText } : {}),
      backup: {
        state,
        policy: {
          enabled: policy.enabled,
          schedule: clip(scheduleWords(policy)),
          retention: clip(retentionWords(policy)),
          ...(policy.every
            ? { everySeconds: Math.round(policy.every / 1000) }
            : {}),
          timezone: policy.timezone,
          onDeploy: policy.onDeploy,
          prune: policy.prune,
          ...(policy.verifyEvery
            ? { verifyEverySeconds: Math.round(policy.verifyEvery / 1000) }
            : {}),
          sources,
        },
        ...(configured
          ? {
              target: {
                status: health.status,
                ...(health.since ? { since: health.since } : {}),
                ...(health.lastProbeAt
                  ? { lastProbeAt: health.lastProbeAt }
                  : {}),
                ...(health.lastError ? { lastError: health.lastError } : {}),
                ...(health.label ? { bucket: health.label.slice(0, 255) } : {}),
              },
            }
          : {}),
        ...(next ? { nextAt: next.toISOString() } : {}),
        ...(b.last
          ? {
              last: {
                at: b.last.at,
                key: clip(b.last.key),
                ...(kind ? { kind } : {}),
                trigger: b.last.trigger,
                ...(b.last.tag ? { tag: b.last.tag } : {}),
                ...(b.last.release ? { release: b.last.release } : {}),
                rawBytes: b.last.rawBytes,
                storedBytes: b.last.storedBytes,
                durationMs: b.last.durationMs,
                ...(b.last.databases.length > 0 || !compose
                  ? {
                      files: b.last.databases.length,
                      databases: b.last.databases.slice(0, 20).map((d) => ({
                        path: clip(d.path),
                        rawBytes: d.rawBytes,
                        integrity: clip(d.integrity),
                        tables: d.tables,
                        ...(d.topTables
                          ? {
                              topTables: d.topTables.slice(0, 5).map((t) => ({
                                table: clip(t.table),
                                rows: t.rows,
                              })),
                            }
                          : {}),
                      })),
                    }
                  : {}),
                ...(b.last.anomalies?.length
                  ? { anomalies: b.last.anomalies.slice(0, 10).map(clip) }
                  : {}),
              },
            }
          : {}),
        ...(b.failure
          ? {
              failure: {
                at: b.failure.at,
                stage: b.failure.stage,
                message: clip(b.failure.error),
                consecutive: b.failure.consecutive,
              },
            }
          : {}),
        ...(b.catalog ? { catalog: b.catalog } : {}),
        ...(b.lastVerify
          ? {
              verify: {
                at: b.lastVerify.at,
                ...(b.lastVerify.key ? { key: clip(b.lastVerify.key) } : {}),
                ok: b.lastVerify.ok,
                ...(b.lastVerify.error
                  ? { error: clip(b.lastVerify.error) }
                  : {}),
                ...(b.lastVerify.durationMs !== undefined
                  ? { durationMs: b.lastVerify.durationMs }
                  : {}),
                ...(b.lastVerify.counts ? { counts: b.lastVerify.counts } : {}),
              },
            }
          : {}),
        ...(b.lastRestore
          ? {
              restore: {
                at: b.lastRestore.at,
                key: clip(b.lastRestore.key),
                ...(b.lastRestore.reason
                  ? { reason: clip(b.lastRestore.reason) }
                  : {}),
                trigger: b.lastRestore.trigger,
                status: "done",
                ...(b.lastRestore.preRestoreKey
                  ? { preRestoreKey: clip(b.lastRestore.preRestoreKey) }
                  : {}),
              },
            }
          : {}),
        ...(b.restorePending
          ? {
              restorePending: {
                since: b.restorePending.since,
                reason: clip(b.restorePending.reason),
              },
            }
          : {}),
        notCovered: this.notCovered(app),
      },
    };
  }
}
