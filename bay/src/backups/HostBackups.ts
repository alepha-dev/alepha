import { createHash } from "node:crypto";

import { $inject } from "alepha";
import { $logger } from "alepha/logger";

import { ConfigStore } from "../config/ConfigStore.ts";
import { StateStore } from "../config/StateStore.ts";
import { ControlRefusal, ControlServer } from "../control/ControlServer.ts";
import type { BayPathSet } from "../core/BayPaths.ts";
import { BayDaemon } from "../daemon/BayDaemon.ts";
import { Ledger } from "../daemon/Ledger.ts";
import {
  collectHostFiles,
  DEFAULT_DEBOUNCE_MILLIS,
  encryptHostTar,
  HOST_MANIFEST_SUFFIX,
  HOST_PREFIX,
  HOST_RETENTION,
  HOST_SUFFIX,
  type HostBackupManifest,
  parseHostBackupKey,
  signManifest,
} from "../helpers/hostBackup.ts";
import { packHostTar } from "../helpers/hostTar.ts";
import { BUILT_IN_POLICY, isDue, resolvePolicy } from "../helpers/policy.ts";
import { type BackupEntry, planRetention } from "../helpers/retention.ts";
import { Backups } from "./Backups.ts";
import { type BackupTarget, S3Target } from "./BackupTarget.ts";
import { HostChangeNotifier } from "./HostChangeNotifier.ts";

export {
  collectHostFiles,
  decryptHostTar,
  encryptHostTar,
  fetchVerifiedHostBackup,
  HOST_RETENTION,
  type HostBackupManifest,
  parseHostBackupKey,
  restoreHostTar,
  targetFromConfig,
} from "../helpers/hostBackup.ts";

/**
 * Encrypted backups of Bay's host configuration and secrets (`config.json`,
 * `state.json`, apps' `.env`, stack directories, `ingress/`) to `<prefix>/host/`
 * as an age file (`helpers/age.ts`, #Q5434).
 */
export class HostBackups {
  protected readonly log = $logger();
  protected readonly config = $inject(ConfigStore);
  protected readonly state = $inject(StateStore);
  protected readonly daemon = $inject(BayDaemon);
  protected readonly control = $inject(ControlServer);
  protected readonly ledger = $inject(Ledger);
  protected readonly backups = $inject(Backups);
  protected readonly changes = $inject(HostChangeNotifier);

  protected paths?: BayPathSet;
  protected running = false;
  protected debounceTimer?: ReturnType<typeof setTimeout>;
  protected retry?: { failures: number; at: number };

  /** Debounce window for change-triggered backups (10 minutes in production). */
  public debounceMs = DEFAULT_DEBOUNCE_MILLIS;

  constructor() {
    this.daemon.register({
      name: "host-backups",
      start: ({ paths }) => {
        this.paths = paths;
      },
      stop: () => {
        if (this.debounceTimer) {
          clearTimeout(this.debounceTimer);
          this.debounceTimer = undefined;
        }
      },
    });
    this.config.onChange(() => this.scheduleDebounced("config"));
    this.changes.onChange((reason) => this.scheduleDebounced(reason));
    this.backups.hostBackupTick = (now) => this.tick(now);
    this.registerRoutes();
  }

  /** Set the host paths explicitly (used in tests without booting BayDaemon). */
  public usePaths(paths: BayPathSet): void {
    this.paths = paths;
  }

  protected requirePaths(): BayPathSet {
    if (!this.paths) {
      throw new ControlRefusal(
        { status: 500 },
        { message: "host backup paths are not initialized" },
      );
    }
    return this.paths;
  }

  protected target(): BackupTarget {
    const store = this.backups.target();
    if (!store) {
      throw new ControlRefusal(
        { status: 409 },
        {
          message:
            "backups have nowhere to go: set apps:backup:endpoint, :bucket, :accessKeyId and :secretAccessKey (bay set)",
        },
      );
    }
    return store.target;
  }

  protected requireRecipient(): string {
    const recipient = this.config.current.apps.backup.hostRecipient;
    if (!recipient) {
      throw new ControlRefusal(
        { status: 409 },
        {
          message:
            "apps:backup:hostRecipient is not set: configure an age public key first (bay set apps:backup:hostRecipient age1pq1... or age1..., the public key age-keygen prints)",
        },
      );
    }
    return recipient;
  }

  protected scheduleDebounced(reason: string): void {
    const cancel = () => {
      if (this.debounceTimer) {
        clearTimeout(this.debounceTimer);
        this.debounceTimer = undefined;
      }
    };
    if (!this.paths) {
      cancel();
      return;
    }
    let cfg;
    try {
      cfg = this.config.current;
    } catch {
      cancel();
      return;
    }
    if (
      !cfg.apps.enabled ||
      !cfg.apps.backup.enabled ||
      !cfg.apps.backup.hostRecipient ||
      !this.backups.target()
    ) {
      cancel();
      return;
    }
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = undefined;
      let current;
      try {
        current = this.config.current;
      } catch {
        return;
      }
      if (
        !current.apps.enabled ||
        !current.apps.backup.enabled ||
        !current.apps.backup.hostRecipient ||
        !this.backups.target()
      ) {
        return;
      }
      void this.backup(`change:${reason}`).catch((error) => {
        this.log.warn("Debounced host backup failed", { reason, error });
      });
    }, this.debounceMs);
  }

  /** Daily scheduled check, invoked from `Backups.tick`. */
  public async tick(now = new Date()): Promise<void> {
    const cfg = this.config.current;
    if (
      !this.paths ||
      !cfg.apps.enabled ||
      !cfg.apps.backup.enabled ||
      !cfg.apps.backup.hostRecipient ||
      !this.backups.target()
    ) {
      return;
    }
    if (this.retry && now.getTime() < this.retry.at) return;
    const policy = resolvePolicy([
      { source: "built-in", policy: BUILT_IN_POLICY },
      {
        source: "global",
        policy: {
          enabled: cfg.apps.backup.enabled,
          schedule: { cron: cfg.apps.backup.schedule },
        },
      },
    ]);
    const lastAt = this.state.current.hostBackup?.last?.at;
    const last = lastAt ? new Date(lastAt) : undefined;
    if (!isDue(policy, last, now)) return;
    try {
      await this.backup("schedule");
      this.retry = undefined;
    } catch (error) {
      if (error instanceof ControlRefusal) return;
      const failures = (this.retry?.failures ?? 0) + 1;
      const wait = failures <= 1 ? 60_000 : failures === 2 ? 300_000 : 900_000;
      this.retry = { failures, at: now.getTime() + wait };
    }
  }

  /** Take an encrypted host backup now. */
  public backup(trigger = "manual"): Promise<{
    key: string;
    at: string;
    bytes: number;
    storedBytes: number;
    files: number;
    pruned: number;
  }> {
    return this.ledger.run("host backup", () => this.takeBackup(trigger));
  }

  protected async takeBackup(trigger: string): Promise<{
    key: string;
    at: string;
    bytes: number;
    storedBytes: number;
    files: number;
    pruned: number;
  }> {
    const paths = this.requirePaths();
    const recipient = this.requireRecipient();
    const target = this.target();
    if (this.running) {
      throw new ControlRefusal(
        { status: 409 },
        { message: "a host backup is already running" },
      );
    }
    this.running = true;
    try {
      const appsRoot = this.config.current.apps.dataDir ?? paths.dataDir;
      const collected = collectHostFiles(paths, appsRoot);
      const tar = packHostTar(
        collected.map((f) => ({ path: f.path, data: f.data })),
      );
      const ciphertext = await encryptHostTar(tar, recipient);
      const at = new Date().toISOString();
      const key = `${HOST_PREFIX}${at.replaceAll(":", "-")}${HOST_SUFFIX}`;
      await target.put(key, ciphertext);
      const manifestBody: Omit<HostBackupManifest, "signature"> = {
        at,
        trigger,
        recipient,
        bytes: tar.length,
        storedBytes: ciphertext.length,
        sha256: createHash("sha256").update(ciphertext).digest("hex"),
        files: collected.map((f) => ({
          path: f.path,
          size: f.size,
          sha256: f.sha256,
        })),
      };
      await target.put(
        `${key}.json`,
        JSON.stringify({
          ...manifestBody,
          signature: signManifest(manifestBody, target.signingKey),
        }),
      );
      let pruned = 0;
      try {
        pruned = await this.prune();
      } catch (error) {
        this.log.error("Host backup retention failed", { error });
      }
      await this.state
        .update((s) => {
          s.hostBackup = {
            last: {
              at,
              key,
              trigger,
              bytes: tar.length,
              storedBytes: ciphertext.length,
              files: collected.length,
            },
          };
        })
        .catch(() => {});
      this.log.info("Host backup stored", {
        key,
        trigger,
        files: collected.length,
        storedBytes: ciphertext.length,
        pruned,
      });
      return {
        key,
        at,
        bytes: tar.length,
        storedBytes: ciphertext.length,
        files: collected.length,
        pruned,
      };
    } catch (error) {
      if (!(error instanceof ControlRefusal)) {
        await this.state
          .update((s) => {
            s.hostBackup = {
              ...s.hostBackup,
              failure: {
                at: new Date().toISOString(),
                error: (error as Error).message.slice(0, 500),
                consecutive: (s.hostBackup?.failure?.consecutive ?? 0) + 1,
              },
            };
          })
          .catch(() => {});
      }
      throw error;
    } finally {
      this.running = false;
    }
  }

  public async listAll(): Promise<{
    complete: BackupEntry[];
    incomplete: BackupEntry[];
  }> {
    const target = this.target();
    const objects = await target.list(HOST_PREFIX);
    const grouped = new Map<
      string,
      {
        at: Date;
        hasData: boolean;
        hasManifest: boolean;
        dataSize: number;
        totalSize: number;
        objects: string[];
      }
    >();
    for (const o of objects) {
      const parsed = parseHostBackupKey(o.key);
      if (!parsed) continue;
      let g = grouped.get(parsed.backupKey);
      if (!g) {
        g = {
          at: parsed.at,
          hasData: false,
          hasManifest: false,
          dataSize: 0,
          totalSize: 0,
          objects: [],
        };
        grouped.set(parsed.backupKey, g);
      }
      g.objects.push(o.key);
      g.totalSize += o.size;
      if (parsed.isManifest) g.hasManifest = true;
      else {
        g.hasData = true;
        g.dataSize = o.size;
      }
    }
    const newestFirst = (a: BackupEntry, b: BackupEntry) =>
      b.at.getTime() - a.at.getTime() || b.key.localeCompare(a.key);
    const complete: BackupEntry[] = [];
    const incomplete: BackupEntry[] = [];
    for (const [key, g] of grouped) {
      const sortedObjects = g.objects.toSorted(
        (a, b) =>
          Number(b.endsWith(HOST_MANIFEST_SUFFIX)) -
          Number(a.endsWith(HOST_MANIFEST_SUFFIX)),
      );
      const entry: BackupEntry = {
        key,
        at: g.at,
        size: g.hasData ? g.dataSize : g.totalSize,
        files: g.hasData ? 1 : 0,
        objects: sortedObjects,
      };
      if (g.hasData && g.hasManifest) complete.push(entry);
      else incomplete.push(entry);
    }
    return {
      complete: complete.sort(newestFirst),
      incomplete: incomplete.sort(newestFirst),
    };
  }

  /** Every complete host backup, newest first. */
  public async list(): Promise<
    Array<{ key: string; at: string; storedBytes: number }>
  > {
    const { complete } = await this.listAll();
    return complete.map((e) => ({
      key: e.key,
      at: e.at.toISOString(),
      storedBytes: e.size,
    }));
  }

  /** Prune host backups under fixed 30 daily + 12 monthly retention, manifest-first with locked-delete tolerance. */
  public async prune(now = new Date()): Promise<number> {
    const target = this.target();
    const { complete, incomplete } = await this.listAll();
    const decisions = planRetention(complete, incomplete, HOST_RETENTION, now);
    let pruned = 0;
    for (const d of decisions) {
      if (d.keep) continue;
      const deleted = await S3Target.deleteBackupObjects(
        target,
        d.entry.objects,
        (lockedKey) =>
          this.log.debug("Deferred pruning locked host backup", {
            key: d.entry.key,
            object: lockedKey,
          }),
      );
      if (deleted) pruned++;
    }
    return pruned;
  }

  public status() {
    const b = this.config.current.apps.backup;
    return {
      recipient: b.hostRecipient ?? null,
      target: this.backups.target()?.target.label ?? null,
      enabled: b.enabled,
      schedule: b.schedule,
      retention: "30 daily, 12 monthly",
      last: this.state.current.hostBackup?.last ?? null,
      failure: this.state.current.hostBackup?.failure ?? null,
    };
  }

  protected registerRoutes(): void {
    const refusing = async <T>(run: () => Promise<T>): Promise<T> => {
      try {
        return await run();
      } catch (error) {
        if (error instanceof ControlRefusal) throw error;
        throw new ControlRefusal((error as Error).message);
      }
    };
    this.control.route("POST", "/v1/host/backup", ({ body }) =>
      refusing(async () => {
        const b = body as { now?: unknown };
        if (b.now === true) {
          return { backup: await this.backup("manual") };
        }
        return { status: this.status() };
      }),
    );
    this.control.route("POST", "/v1/host/backups", () =>
      refusing(async () => ({ backups: await this.list() })),
    );
  }
}
