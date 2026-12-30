import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import {
  chownSync,
  copyFileSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { join, relative } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip, createGzip } from "node:zlib";

import { AlephaError, $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";

import { type AppRecord, AppStore } from "../apps/AppStore.ts";
import { AppSupervisor } from "../apps/AppSupervisor.ts";
import { DockerClient } from "../apps/DockerClient.ts";
import { Backups } from "../backups/Backups.ts";
import { type BackupTarget, S3Target } from "../backups/BackupTarget.ts";
import { ControlRefusal } from "../control/ControlServer.ts";
import { Ledger } from "../daemon/Ledger.ts";
import {
  type EffectivePolicy,
  keepsEverything,
  policyLine,
} from "../helpers/policy.ts";
import {
  type BackupEntry,
  checkTag,
  planRetention,
  type RetentionRules,
} from "../helpers/retention.ts";
import {
  inspectionOk,
  snapshot,
  verify as verifySqlite,
} from "../helpers/sqlite.ts";
import type { StackBackup } from "../helpers/xlore.ts";
import { ComposeRunner } from "./ComposeRunner.ts";
import { Stacks } from "./Stacks.ts";
import { StackStore } from "./StackStore.ts";

export interface ParsedDumpKey {
  dumpKey: string;
  isManifest: boolean;
  at: Date;
  iso: string;
  tag?: string;
}

/** A service dump's manifest, signed with the target's key: a restore refuses any other. */
export interface ServiceDumpManifest {
  stack: string;
  env: string;
  service: string;
  kind: "postgres" | "sqlite" | "command";
  at: string;
  /** The dump's own bytes and digest, before compression. */
  bytes: number;
  sha256: string;
  /** What the dump leaves out, for whoever restores it. */
  excludes: string[];
  signature: string;
}

/**
 * Backups of the services Compose runs (`x-lore.backup`), on the same
 * target as the apps' and beside them, under
 * `stacks/<project>/<service>/`:
 *
 * - `postgres`: `pg_dump` in its custom format inside the container,
 *   checked with `pg_restore --list` before it is kept, and restored with
 *   `pg_restore --clean --if-exists` in one transaction, so a restore that
 *   fails halfway leaves the database as it was;
 * - `sqlite`: the file in the service's named volume, copied from the host
 *   with `VACUUM INTO` (consistent while the service writes) and checked
 *   with `integrity_check`; restored with the service stopped;
 * - `command`: the hook's stdout is the dump, its `restore` reads it back.
 *
 * Each dump is gzipped and carries a manifest signed with the target's key,
 * so a restore never replays a file somebody else put in the bucket.
 */
export class StackBackups {
  /** Dumps kept per service; the oldest go first. */
  public static readonly KEEP_SERVICE_DUMPS = 14;
  protected static readonly DUMP_SUFFIX = ".dump.gz";
  protected static readonly DUMP_MANIFEST_SUFFIX = ".dump.gz.json";
  protected static readonly DUMP_BASE =
    /^(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}(?:\.\d+)?Z)(?:-(.+))?$/;

  /**
   * Parse a stack dump or manifest key under `prefix`: accepts both legacy
   * untagged names (`<ISO>.dump.gz`) and tagged names (`<ISO>-<tag>.dump.gz`).
   */
  public static parseDumpKey(
    prefix: string,
    fullKey: string,
  ): ParsedDumpKey | undefined {
    if (!fullKey.startsWith(prefix)) return undefined;
    const rel = fullKey.slice(prefix.length);
    if (rel.includes("/")) return undefined;
    let isManifest = false;
    let base: string;
    let dumpKey: string;
    if (rel.endsWith(StackBackups.DUMP_MANIFEST_SUFFIX)) {
      isManifest = true;
      base = rel.slice(0, -StackBackups.DUMP_MANIFEST_SUFFIX.length);
      dumpKey = fullKey.slice(0, -".json".length);
    } else if (rel.endsWith(StackBackups.DUMP_SUFFIX)) {
      base = rel.slice(0, -StackBackups.DUMP_SUFFIX.length);
      dumpKey = fullKey;
    } else {
      return undefined;
    }
    const m = StackBackups.DUMP_BASE.exec(base);
    if (!m) return undefined;
    const iso = m[1]!.replace(/T(\d\d)-(\d\d)-(\d\d)/, "T$1:$2:$3");
    const at = new Date(iso);
    if (Number.isNaN(at.getTime())) return undefined;
    const tag = m[2];
    if (tag !== undefined) {
      try {
        checkTag(tag);
      } catch {
        return undefined;
      }
    }
    return { dumpKey, isManifest, at, iso, tag };
  }

  protected static kindOf(hook: StackBackup): ServiceDumpManifest["kind"] {
    return "postgres" in hook
      ? "postgres"
      : "sqlite" in hook
        ? "sqlite"
        : "command";
  }

  protected static signed(
    m: Omit<ServiceDumpManifest, "signature">,
    key: Buffer,
  ): string {
    return createHmac("sha256", key)
      .update(
        JSON.stringify([
          m.stack,
          m.env,
          m.service,
          m.kind,
          m.at,
          m.bytes,
          m.sha256,
          m.excludes,
        ]),
      )
      .digest("hex");
  }
  protected readonly log = $logger();
  protected readonly store = $inject(AppStore);
  protected readonly stacks = $inject(Stacks);
  protected readonly backups = $inject(Backups);
  protected readonly supervisor = $inject(AppSupervisor);
  protected readonly ledger = $inject(Ledger);
  protected readonly running = new Set<string>();
  protected readonly verifying = new Set<string>();
  protected readonly composeRunner = $inject(ComposeRunner);
  protected readonly dateTime = $inject(DateTimeProvider);

  protected target(): BackupTarget {
    const store = this.backups.target();
    if (!store)
      throw new ControlRefusal(
        { status: 412 },
        {
          message:
            "backups have nowhere to go: set apps:backup:endpoint, :bucket, :accessKeyId and :secretAccessKey (bay set)",
        },
      );
    return store.target;
  }

  protected member(stack: string, env: string, service: string): AppRecord {
    const member = this.stacks
      .members(stack, env)
      .find((m) => m.service === service);
    if (!member)
      throw new ControlRefusal(
        { status: 404 },
        {
          message: `${StackStore.stackKey(stack, env)} has no service ${service}`,
        },
      );
    if (member.serviceKind === "app")
      throw new ControlRefusal(
        `${service} is an app service: back it up as an app (bay apps backup ${member.name}/${env})`,
      );
    if (!member.stackBackup)
      throw new ControlRefusal(
        `service ${service} declares no x-lore.backup: add {postgres: {user, db}}, {sqlite: "/path.db"} or {command: "..."} to back it up`,
      );
    return member;
  }

  protected prefix(stack: string, env: string, service: string): string {
    return `stacks/${AppStore.stackProject(stack, env)}/${service}/`;
  }

  protected workDir(stack: string, env: string): string {
    const dir = join(this.stacks.dir(stack, env), ".backups");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  }

  /** Take one dump now. An upgrade waits for it (#Q5301). */
  public backup(
    stack: string,
    env: string,
    service: string,
    options: { trigger?: string; tag?: string } = {},
  ): Promise<{
    key: string;
    bytes: number;
    storedBytes: number;
    pruned: number;
    tag?: string;
  }> {
    return this.ledger.run(
      `backup ${AppStore.appKey(service, env)} of ${stack}`,
      () => this.takeDump(stack, env, service, options),
    );
  }

  protected async takeDump(
    stack: string,
    env: string,
    service: string,
    options: { trigger?: string; tag?: string } = {},
  ): Promise<{
    key: string;
    bytes: number;
    storedBytes: number;
    pruned: number;
    tag?: string;
  }> {
    const tag = options.tag?.trim() || undefined;
    try {
      checkTag(tag);
    } catch (error) {
      throw new ControlRefusal((error as Error).message);
    }
    const member = this.member(stack, env, service);
    const memberKey = AppStore.appKey(member.name, env);
    if (this.running.has(memberKey))
      throw new ControlRefusal(
        { status: 409 },
        {
          message: `a backup of ${StackStore.stackKey(stack, env)} ${service} is already running`,
        },
      );
    this.running.add(memberKey);
    const hook = member.stackBackup as StackBackup;
    const container = DockerClient.containerName(memberKey);
    const work = this.workDir(stack, env);
    const raw = join(work, `${randomBytes(6).toString("hex")}.dump`);
    const gz = `${raw}.gz`;
    const started = this.dateTime.nowMillis();
    try {
      await this.dump(container, hook, raw);
      const bytes = statSync(raw).size;
      if (!bytes)
        throw new AlephaError(
          `the backup of ${service} wrote nothing: check its x-lore.backup`,
        );
      const sha256 = createHash("sha256");
      await pipeline(createReadStream(raw), sha256);
      await pipeline(
        createReadStream(raw),
        createGzip(),
        createWriteStream(gz),
      );
      const target = this.target();
      const at = this.dateTime.nowISOString();
      const key = `${this.prefix(stack, env, service)}${at.replaceAll(":", "-")}${tag ? `-${tag}` : ""}${StackBackups.DUMP_SUFFIX}`;
      const storedBytes = await target.putFile(key, gz);
      const manifest = {
        stack,
        env,
        service,
        kind: StackBackups.kindOf(hook),
        at,
        bytes,
        sha256: sha256.digest("hex"),
        excludes:
          "sqlite" in hook
            ? [`files beside ${hook.sqlite} in the volumes of ${service}`]
            : [
                `files in the volumes of ${service} (the hook dumps its database, not its disk)`,
              ],
      };
      try {
        await target.put(
          `${key}.json`,
          JSON.stringify({
            ...manifest,
            signature: StackBackups.signed(manifest, target.signingKey),
          }),
        );
      } catch (error) {
        await target.delete(key).catch(() => {});
        throw error;
      }
      const durationMs = this.dateTime.nowMillis() - started;
      const policy = this.backups.effective(member);
      let pruned = 0;
      if (!keepsEverything(policy)) {
        try {
          pruned = await this.prune(stack, env, service, policy);
        } catch (error) {
          this.log.error("Retention failed after a stack service dump", {
            stack: StackStore.stackKey(stack, env),
            service,
            error,
          });
        }
      }
      const catalogEntries = (
        await this.listAll(stack, env, service).catch(() => undefined)
      )?.complete;
      await this.store
        .patch(memberKey, (a) => {
          a.backup ??= {};
          a.backup.last = {
            at,
            key,
            trigger: options.trigger ?? "manual",
            ...(tag ? { tag } : {}),
            rawBytes: bytes,
            storedBytes,
            durationMs,
            databases: [],
          };
          a.backup.failure = undefined;
          if (catalogEntries) {
            a.backup.catalog = {
              listedAt: new Date().toISOString(),
              count: catalogEntries.length,
              totalBytes: catalogEntries.reduce((n, e) => n + e.size, 0),
              newestAt: catalogEntries[0]?.at.toISOString(),
              oldestAt: catalogEntries.at(-1)?.at.toISOString(),
            };
          }
        })
        .catch(() => {});
      this.log.info("Backed up a stack service", {
        stack: StackStore.stackKey(stack, env),
        service,
        key,
        ...(tag ? { tag } : {}),
        pruned,
      });
      this.backups.reportServiceEvent(member, "backup.completed", {
        key,
        trigger: options.trigger ?? "manual",
        rawBytes: bytes,
        storedBytes,
        pruned,
        ...(tag ? { tag } : {}),
      });
      return { key, bytes, storedBytes, pruned, ...(tag ? { tag } : {}) };
    } catch (error) {
      if (!(error instanceof ControlRefusal)) {
        const message = (error as Error).message.slice(0, 500);
        await this.store
          .patch(memberKey, (a) => {
            a.backup ??= {};
            a.backup.failure = {
              at: new Date().toISOString(),
              stage: "backup",
              error: message,
              consecutive: (a.backup.failure?.consecutive ?? 0) + 1,
            };
          })
          .catch(() => {});
        this.backups.reportServiceEvent(member, "backup.failed", {
          stage: "backup",
          error: message,
        });
      }
      throw error;
    } finally {
      this.running.delete(memberKey);
      rmSync(raw, { force: true });
      rmSync(gz, { force: true });
    }
  }

  /** Complete dumps (paired with a manifest) and incomplete uploads, newest first. */
  public async listAll(
    stack: string,
    env: string,
    service: string,
  ): Promise<{ complete: BackupEntry[]; incomplete: BackupEntry[] }> {
    this.member(stack, env, service);
    const prefix = this.prefix(stack, env, service);
    const objects = await this.target().list(prefix);
    const grouped = new Map<
      string,
      {
        at: Date;
        tag?: string;
        hasDump: boolean;
        hasManifest: boolean;
        dumpSize: number;
        totalSize: number;
        objects: string[];
      }
    >();
    for (const o of objects) {
      const parsed = StackBackups.parseDumpKey(prefix, o.key);
      if (!parsed) continue;
      let g = grouped.get(parsed.dumpKey);
      if (!g) {
        g = {
          at: parsed.at,
          tag: parsed.tag,
          hasDump: false,
          hasManifest: false,
          dumpSize: 0,
          totalSize: 0,
          objects: [],
        };
        grouped.set(parsed.dumpKey, g);
      }
      g.objects.push(o.key);
      g.totalSize += o.size;
      if (parsed.isManifest) g.hasManifest = true;
      else {
        g.hasDump = true;
        g.dumpSize = o.size;
      }
    }
    const newestFirst = (a: BackupEntry, b: BackupEntry) =>
      b.at.getTime() - a.at.getTime() || b.key.localeCompare(a.key);
    const complete: BackupEntry[] = [];
    const incomplete: BackupEntry[] = [];
    for (const [key, g] of grouped) {
      const sortedObjects = g.objects.toSorted(
        (a, b) =>
          Number(b.endsWith(StackBackups.DUMP_MANIFEST_SUFFIX)) -
          Number(a.endsWith(StackBackups.DUMP_MANIFEST_SUFFIX)),
      );
      const entry: BackupEntry = {
        key,
        at: g.at,
        size: g.hasDump ? g.dumpSize : g.totalSize,
        files: g.hasDump ? 1 : 0,
        ...(g.tag ? { tag: g.tag } : {}),
        objects: sortedObjects,
      };
      if (g.hasDump && g.hasManifest) complete.push(entry);
      else incomplete.push(entry);
    }
    return {
      complete: complete.sort(newestFirst),
      incomplete: incomplete.sort(newestFirst),
    };
  }

  /** Every complete dump of a service, newest first. */
  public async list(
    stack: string,
    env: string,
    service: string,
  ): Promise<
    Array<{ key: string; at: string; storedBytes: number; tag?: string }>
  > {
    const { complete } = await this.listAll(stack, env, service);
    return complete.map((e) => ({
      key: e.key,
      at: e.at.toISOString(),
      storedBytes: e.size,
      ...(e.tag ? { tag: e.tag } : {}),
    }));
  }

  /** Effective backup policy for a stack service. */
  public policy(stack: string, env: string, service: string): EffectivePolicy {
    return this.backups.effective(this.member(stack, env, service));
  }

  /** Set or clear (null) the operator backup policy layer for a stack service. */
  public async setPolicy(
    stack: string,
    env: string,
    service: string,
    raw: unknown,
  ): Promise<EffectivePolicy> {
    const member = this.member(stack, env, service);
    return this.backups.setPolicy(AppStore.appKey(member.name, env), raw);
  }

  /** The retention plan for a stack service: what each rule keeps and what prune deletes. */
  public async plan(
    stack: string,
    env: string,
    service: string,
    now = new Date(),
  ): Promise<{
    policy: string;
    prunes: boolean;
    backups: Array<{
      key: string;
      at: string;
      storedBytes: number;
      tag?: string;
      incomplete?: boolean;
      keep: boolean;
      reasons: string[];
    }>;
  }> {
    const member = this.member(stack, env, service);
    const policy = this.backups.effective(member);
    const { complete, incomplete } = await this.listAll(stack, env, service);
    const decisions = planRetention(complete, incomplete, policy, now);
    return {
      policy: policyLine(policy),
      prunes: !keepsEverything(policy),
      backups: decisions.map((d) => ({
        key: d.entry.key,
        at: d.entry.at.toISOString(),
        storedBytes: d.entry.size,
        ...(d.entry.tag ? { tag: d.entry.tag } : {}),
        ...(d.incomplete ? { incomplete: true } : {}),
        keep: d.keep,
        reasons: d.reasons,
      })),
    };
  }

  /** Backups list plus effective policy line and last verify result for `bay stacks backups`. */
  public async summary(stack: string, env: string, service: string) {
    const member = this.member(stack, env, service);
    const backups = await this.list(stack, env, service);
    return {
      backups,
      policy: policyLine(this.backups.effective(member)),
      ...(member.backup?.lastVerify
        ? { lastVerify: member.backup.lastVerify }
        : {}),
    };
  }

  /**
   * Sweep leftover throwaway restore-test containers on Bay startup (in case
   * Bay died mid-test) (#Q5436).
   */
  public async sweepRestoreTests(): Promise<number> {
    const ids = await this.supervisor.docker.listByLabel(
      `${DockerClient.RESTORE_TEST_LABEL}=1`,
    );
    for (const id of ids) {
      await this.supervisor.docker.removeContainer(id, { volumes: true });
    }
    if (ids.length) {
      this.log.info("Swept leftover stack restore-test containers", {
        count: ids.length,
      });
    }
    return ids.length;
  }

  /**
   * Restore-test a stack service's newest (or named) dump in an isolated
   * throwaway container (`--network none`, no published port, no live volume,
   * using the live container's image ID) — or via SQLite `integrity_check` for
   * SQLite hooks (#Q5436). Never touches the live service.
   */
  public verify(
    stack: string,
    env: string,
    service: string,
    key?: string,
  ): Promise<{
    key: string;
    ok: boolean;
    durationMs: number;
    counts?: {
      tables: number;
      foreignKeys?: number;
      indexes?: number;
      sequences?: number;
    };
  }> {
    return this.ledger.run(
      `verify backup ${AppStore.appKey(service, env)} of ${stack}`,
      () => this.runVerify(stack, env, service, key),
    );
  }

  protected async runVerify(
    stack: string,
    env: string,
    service: string,
    key?: string,
  ): Promise<{
    key: string;
    ok: boolean;
    durationMs: number;
    counts?: {
      tables: number;
      foreignKeys?: number;
      indexes?: number;
      sequences?: number;
    };
  }> {
    const member = this.member(stack, env, service);
    const memberKey = AppStore.appKey(member.name, env);
    const hook = member.stackBackup as StackBackup;
    if ("command" in hook && !hook.restore) {
      throw new ControlRefusal(
        `service ${service} declares no x-lore.backup.restore: cannot restore-test a command hook without one`,
      );
    }
    if (this.verifying.has(memberKey)) {
      throw new ControlRefusal(
        { status: 409 },
        {
          message: `a restore test of ${StackStore.stackKey(stack, env)} ${service} is already running`,
        },
      );
    }
    const target = this.target();
    const chosen = key ?? (await this.list(stack, env, service))[0]?.key ?? "";
    if (!chosen)
      throw new ControlRefusal(
        { status: 404 },
        { message: `service ${service} has no backup yet` },
      );
    if (!chosen.startsWith(this.prefix(stack, env, service)))
      throw new ControlRefusal(
        `${chosen} is not a backup of ${StackStore.stackKey(stack, env)} ${service}`,
      );
    this.verifying.add(memberKey);
    const started = this.dateTime.nowMillis();
    const at = new Date().toISOString();
    const work = this.workDir(stack, env);
    const raw = join(work, `${randomBytes(6).toString("hex")}.verify`);
    try {
      const manifest = await this.manifest(target, chosen);
      if (
        manifest.stack !== stack ||
        manifest.env !== env ||
        manifest.service !== service ||
        manifest.kind !== StackBackups.kindOf(hook)
      )
        throw new ControlRefusal(
          `${chosen} is a ${manifest.kind} dump of ${manifest.stack}/${manifest.env} ${manifest.service}, not one this service restores`,
        );

      // Download, gunzip, and verify sha256 against the signed manifest.
      const sha256 = createHash("sha256");
      await pipeline(
        Readable.fromWeb((await target.stream(chosen)) as any),
        createGunzip(),
        async function* (source) {
          for await (const chunk of source) {
            sha256.update(chunk);
            yield chunk;
          }
        },
        createWriteStream(raw, { mode: 0o600 }),
      );
      if (sha256.digest("hex") !== manifest.sha256)
        throw new AlephaError(
          `${chosen} does not match its manifest: it was changed after it was taken`,
        );

      let counts:
        | {
            tables: number;
            foreignKeys?: number;
            indexes?: number;
            sequences?: number;
          }
        | undefined;

      if ("sqlite" in hook) {
        const inspection = verifySqlite(raw);
        if (!inspectionOk(inspection))
          throw new AlephaError(
            `sqlite restore test failed integrity_check: ${inspection.integrity}`,
          );
        counts = { tables: inspection.tables };
      } else {
        // Read-only inspect of the live container to pin the exact running image ID.
        const liveContainer = DockerClient.containerName(memberKey);
        const liveInfo = await this.supervisor.docker.inspect(liveContainer);
        const imageId = liveInfo?.Image;
        if (typeof imageId !== "string" || !imageId) {
          throw new AlephaError(
            `cannot determine image ID of live container ${liveContainer}`,
          );
        }
        const testContainer = `bay-restore-test-${randomBytes(6).toString("hex")}`;
        if ("postgres" in hook) {
          const password = randomBytes(16).toString("hex");
          try {
            await this.supervisor.docker.create(testContainer, {
              key: testContainer,
              image: imageId,
              env: {
                POSTGRES_USER: hook.postgres.user,
                POSTGRES_DB: hook.postgres.db,
                POSTGRES_PASSWORD: password,
              },
              mounts: [],
              noNetwork: true,
              noRestart: true,
              extraLabels: { [DockerClient.RESTORE_TEST_LABEL]: "1" },
            });
            await this.waitPgReady(
              testContainer,
              hook.postgres.user,
              hook.postgres.db,
            );
            await this.exec(
              testContainer,
              [
                "pg_restore",
                "--clean",
                "--if-exists",
                "--no-owner",
                "--single-transaction",
                "-U",
                hook.postgres.user,
                "-d",
                hook.postgres.db,
              ],
              { stdin: raw, env: { PGPASSWORD: password } },
            );
            counts = await this.postgresCounts(
              testContainer,
              hook.postgres.user,
              hook.postgres.db,
              password,
            );
          } finally {
            await this.supervisor.docker
              .removeContainer(testContainer, { volumes: true })
              .catch(() => {});
          }
        } else {
          // Command hook with restore: keep the throwaway --network none container
          // alive for the exec even if the image's default CMD exits immediately.
          try {
            await this.supervisor.docker.create(testContainer, {
              key: testContainer,
              image: imageId,
              cmd: ["sh", "-c", "sleep 3600"],
              env: {},
              mounts: [],
              noNetwork: true,
              noRestart: true,
              extraLabels: { [DockerClient.RESTORE_TEST_LABEL]: "1" },
            });
            await this.exec(testContainer, ["sh", "-c", hook.restore!], {
              stdin: raw,
            });
          } finally {
            await this.supervisor.docker
              .removeContainer(testContainer, { volumes: true })
              .catch(() => {});
          }
        }
      }

      const durationMs = this.dateTime.nowMillis() - started;
      await this.store
        .patch(memberKey, (a) => {
          a.backup ??= {};
          a.backup.lastVerify = {
            at,
            key: chosen,
            ok: true,
            durationMs,
            ...(counts ? { counts } : {}),
          };
        })
        .catch(() => {});
      this.log.info("Stack service restore test passed", {
        stack: StackStore.stackKey(stack, env),
        service,
        key: chosen,
        durationMs,
        ...(counts ? { counts } : {}),
      });
      this.backups.reportServiceEvent(member, "verify.passed", {
        key: chosen,
        durationMs,
        ...(counts ? { counts } : {}),
      });
      return {
        key: chosen,
        ok: true,
        durationMs,
        ...(counts ? { counts } : {}),
      };
    } catch (error) {
      const durationMs = this.dateTime.nowMillis() - started;
      const message = (error as Error).message.slice(0, 500);
      await this.store
        .patch(memberKey, (a) => {
          a.backup ??= {};
          a.backup.lastVerify = {
            at,
            key: chosen,
            ok: false,
            error: message,
            durationMs,
          };
        })
        .catch(() => {});
      this.log.error("Stack service restore test failed", {
        stack: StackStore.stackKey(stack, env),
        service,
        key: chosen,
        durationMs,
        error,
      });
      this.backups.reportServiceEvent(member, "verify.failed", {
        key: chosen,
        error: message,
        durationMs,
      });
      throw error;
    } finally {
      this.verifying.delete(memberKey);
      rmSync(raw, { force: true });
    }
  }

  protected async waitPgReady(
    container: string,
    user: string,
    db: string,
    timeoutMs = 30_000,
  ): Promise<void> {
    const deadline = this.dateTime.nowMillis() + timeoutMs;
    let lastError = "";
    while (this.dateTime.nowMillis() < deadline) {
      try {
        // Probe TCP loopback (`-h 127.0.0.1`) so we do not race Postgres's
        // temporary Unix-socket-only server during docker-entrypoint initdb.
        await this.exec(container, [
          "pg_isready",
          "-h",
          "127.0.0.1",
          "-U",
          user,
          "-d",
          db,
        ]);
        return;
      } catch (error) {
        lastError = (error as Error).message;
        await Bun.sleep(250);
      }
    }
    throw new AlephaError(
      `throwaway postgres ${container} did not become ready within ${timeoutMs}ms: ${lastError}`,
    );
  }

  protected async postgresCounts(
    container: string,
    user: string,
    db: string,
    password: string,
  ): Promise<{
    tables: number;
    foreignKeys: number;
    indexes: number;
    sequences: number;
  }> {
    const sql = [
      "SELECT",
      "(SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'),",
      "(SELECT count(*) FROM information_schema.table_constraints WHERE constraint_type = 'FOREIGN KEY' AND table_schema = 'public'),",
      "(SELECT count(*) FROM pg_indexes WHERE schemaname = 'public'),",
      "(SELECT count(*) FROM information_schema.sequences WHERE sequence_schema = 'public');",
    ].join(" ");
    const out = await this.execCapture(
      container,
      ["psql", "-U", user, "-d", db, "-t", "-A", "-c", sql],
      { env: { PGPASSWORD: password } },
    );
    const parts = out
      .trim()
      .split("|")
      .map((n) => Number.parseInt(n.trim(), 10));
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) {
      throw new AlephaError(
        `unexpected postgres count output: "${out.trim()}"`,
      );
    }
    return {
      tables: parts[0]!,
      foreignKeys: parts[1]!,
      indexes: parts[2]!,
      sequences: parts[3]!,
    };
  }

  /**
   * Put a dump back in place of the service's live data: the newest, or
   * the one named. Refuses a dump whose manifest is missing, not signed
   * with this target's key, or not of this service.
   */
  public restore(
    stack: string,
    env: string,
    service: string,
    key?: string,
    options?: { reason?: string; trigger?: "cli" | "console" },
  ): Promise<{ key: string; bytes: number }> {
    return this.ledger.run(
      `restore ${AppStore.appKey(service, env)} of ${stack}`,
      () => this.putBack(stack, env, service, key, options),
    );
  }

  protected async putBack(
    stack: string,
    env: string,
    service: string,
    key?: string,
    options?: { reason?: string; trigger?: "cli" | "console" },
  ): Promise<{ key: string; bytes: number }> {
    const member = this.member(stack, env, service);
    const hook = member.stackBackup as StackBackup;
    const target = this.target();
    const chosen = key ?? (await this.list(stack, env, service))[0]?.key;
    if (!chosen)
      throw new ControlRefusal(
        { status: 404 },
        { message: `service ${service} has no backup yet` },
      );
    if (!chosen.startsWith(this.prefix(stack, env, service)))
      throw new ControlRefusal(
        `${chosen} is not a backup of ${StackStore.stackKey(stack, env)} ${service}`,
      );
    const manifest = await this.manifest(target, chosen);
    if (
      manifest.stack !== stack ||
      manifest.env !== env ||
      manifest.service !== service ||
      manifest.kind !== StackBackups.kindOf(hook)
    )
      throw new ControlRefusal(
        `${chosen} is a ${manifest.kind} dump of ${manifest.stack}/${manifest.env} ${manifest.service}, not one this service restores`,
      );
    if ("command" in hook && !hook.restore)
      throw new ControlRefusal(
        `service ${service} declares no x-lore.backup.restore: Bay cannot read a command's dump back without one`,
      );

    const work = this.workDir(stack, env);
    const raw = join(work, `${randomBytes(6).toString("hex")}.restore`);
    try {
      const sha256 = createHash("sha256");
      await pipeline(
        Readable.fromWeb((await target.stream(chosen)) as any),
        createGunzip(),
        async function* (source) {
          for await (const chunk of source) {
            sha256.update(chunk);
            yield chunk;
          }
        },
        createWriteStream(raw, { mode: 0o600 }),
      );
      if (sha256.digest("hex") !== manifest.sha256)
        throw new AlephaError(
          `${chosen} does not match its manifest: it was changed after it was taken`,
        );
      const container = DockerClient.containerName(
        AppStore.appKey(member.name, env),
      );
      if ("postgres" in hook)
        await this.exec(
          container,
          [
            "pg_restore",
            "--clean",
            "--if-exists",
            "--no-owner",
            "--single-transaction",
            "-U",
            hook.postgres.user,
            "-d",
            hook.postgres.db,
          ],
          { stdin: raw },
        );
      else if ("sqlite" in hook)
        await this.restoreSqlite(
          stack,
          env,
          service,
          container,
          hook.sqlite,
          raw,
        );
      else
        await this.exec(container, ["sh", "-c", hook.restore!], { stdin: raw });
      const at = new Date().toISOString();
      const reason = options?.reason?.slice(0, 500);
      await this.store.patch(AppStore.appKey(member.name, env), (a) => {
        a.backup ??= {};
        a.backup.lastRestore = {
          at,
          key: chosen,
          trigger: options?.trigger ?? "cli",
          ...(reason ? { reason } : {}),
        };
      });
      this.log.info("Restored a stack service", {
        stack: StackStore.stackKey(stack, env),
        service,
        key: chosen,
      });
      this.backups.reportServiceEvent(member, "restore.completed", {
        key: chosen,
        bytes: manifest.bytes,
        ...(reason ? { reason } : {}),
      });
      return { key: chosen, bytes: manifest.bytes };
    } catch (error) {
      if (!(error instanceof ControlRefusal)) {
        this.backups.reportServiceEvent(member, "restore.failed", {
          key: chosen,
          error: (error as Error).message.slice(0, 500),
        });
      }
      throw error;
    } finally {
      rmSync(raw, { force: true });
    }
  }

  protected async manifest(
    target: BackupTarget,
    key: string,
  ): Promise<ServiceDumpManifest> {
    const body = await target.get(`${key}.json`);
    if (!body)
      throw new ControlRefusal(
        `${key} has no manifest: Bay restores only what it backed up`,
      );
    const m = JSON.parse(new TextDecoder().decode(body)) as ServiceDumpManifest;
    const want = Buffer.from(StackBackups.signed(m, target.signingKey), "hex");
    const got = Buffer.from(String(m.signature ?? ""), "hex");
    if (got.length !== want.length || !timingSafeEqual(got, want))
      throw new ControlRefusal(
        `${key}'s manifest is not signed with this target's key: refused`,
      );
    return m;
  }

  public async prune(
    stack: string,
    env: string,
    service: string,
    rules?: RetentionRules,
    now = new Date(),
  ): Promise<number> {
    const member = this.member(stack, env, service);
    const effective = rules ?? this.backups.effective(member);
    const target = this.target();
    const { complete, incomplete } = await this.listAll(stack, env, service);
    const decisions = planRetention(complete, incomplete, effective, now);
    let pruned = 0;
    for (const d of decisions) {
      if (d.keep) continue;
      const deleted = await S3Target.deleteBackupObjects(
        target,
        d.entry.objects,
        (lockedKey) =>
          this.log.debug("Deferred pruning locked stack dump", {
            stack: StackStore.stackKey(stack, env),
            service,
            key: d.entry.key,
            object: lockedKey,
          }),
      );
      if (deleted) pruned++;
    }
    return pruned;
  }

  protected async dump(
    container: string,
    hook: StackBackup,
    out: string,
  ): Promise<void> {
    if ("postgres" in hook) {
      await this.exec(
        container,
        [
          "pg_dump",
          "-U",
          hook.postgres.user,
          "-d",
          hook.postgres.db,
          "--format=custom",
          "-Z0",
        ],
        { stdout: out },
      );
      await this.exec(container, ["pg_restore", "--list"], {
        stdin: out,
        stdout: "/dev/null",
      });
      return;
    }
    if ("sqlite" in hook) {
      const file = await this.hostPath(container, hook.sqlite);
      snapshot(file, out);
      return;
    }
    await this.exec(container, ["sh", "-c", hook.command], { stdout: out });
  }

  /** A path in the container, as the host reaches it: under one of its named volumes. */
  protected async hostPath(container: string, path: string): Promise<string> {
    const info = await this.supervisor.docker.json<{
      Mounts?: Array<{ Type: string; Source: string; Destination: string }>;
    }>("GET", `/containers/${container}/json`);
    const mount = (info.Mounts ?? [])
      .filter((m) => m.Type === "volume")
      .filter(
        (m) => path === m.Destination || path.startsWith(`${m.Destination}/`),
      )
      .sort((a, b) => b.Destination.length - a.Destination.length)[0];
    if (!mount)
      throw new ControlRefusal(
        `${path} is in none of the container's named volumes: x-lore.backup.sqlite backs up a file in one`,
      );
    const file = join(mount.Source, relative(mount.Destination, path));
    if (!existsSync(file))
      throw new ControlRefusal(`${path} does not exist in its volume yet`);
    return file;
  }

  protected async restoreSqlite(
    stack: string,
    env: string,
    service: string,
    container: string,
    path: string,
    dump: string,
  ): Promise<void> {
    const file = await this.hostPath(container, path);
    const owner = statSync(file);
    const project = AppStore.stackProject(stack, env);
    await this.composeRunner.run(this.stacks.dir(stack, env), project, [
      "stop",
      service,
    ]);
    try {
      for (const side of ["-wal", "-shm", "-journal"])
        rmSync(`${file}${side}`, { force: true });
      copyFileSync(dump, file);
      if (process.getuid?.() === 0) chownSync(file, owner.uid, owner.gid);
    } finally {
      await this.composeRunner.run(this.stacks.dir(stack, env), project, [
        "start",
        service,
      ]);
    }
  }

  /** `docker exec` in a service's container, its stdin, stdout files, and env. */
  protected exec(
    container: string,
    argv: string[],
    io: { stdin?: string; stdout?: string; env?: Record<string, string> } = {},
  ): Promise<void> {
    return this.composeRunner.exec(container, argv, io);
  }

  /** `docker exec` capturing stdout as text. */
  protected async execCapture(
    container: string,
    argv: string[],
    io: { env?: Record<string, string> } = {},
  ): Promise<string> {
    const envFlags = Object.entries(io.env ?? {}).flatMap(([k, v]) => [
      "-e",
      `${k}=${v}`,
    ]);
    const proc = Bun.spawn(
      [this.composeRunner.bin, "exec", ...envFlags, container, ...argv],
      {
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const [stdout, err, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    if (code !== 0)
      throw new AlephaError(
        `${argv.join(" ")} in ${container} failed: ${err.trim().split("\n").slice(-5).join("\n")}`,
      );
    return stdout;
  }
}
