import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import {
  copyFileSync,
  createReadStream,
  createWriteStream,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  closeSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix, relative, sep } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip, createGzip } from "node:zlib";

import { AlephaError } from "alepha";

import { type BackupTarget, S3Target } from "./BackupTarget.ts";
import {
  type BackupEntry,
  checkTag,
  type Decision,
  formatStamp,
  parseStamp,
  planRetention,
  type RetentionRules,
} from "../helpers/retention.ts";
import {
  discoverSqlite,
  type Inspection,
  inspectionOk,
  SQLITE_SIDECARS,
  snapshot,
  verify,
} from "../helpers/sqlite.ts";
import type { BackupTarget } from "./BackupTarget.ts";

export interface ManifestFile extends Inspection {
  path: string;
  key: string;
  rawBytes: number;
  storedBytes: number;
  sha256: string;
}

export interface Manifest {
  format: number;
  createdAt: string;
  app: string;
  env: string;
  instance: string;
  /** The machine that wrote it: another one writing the same instance is a collision. */
  machineId?: string;
  release?: string;
  trigger?: string;
  tag?: string;
  bay?: string;
  files: ManifestFile[];
  skipped?: string[];
  appSecretSha256?: string;
  /** HMAC-SHA256 of the manifest without this field, keyed by the target. */
  signature?: string;
}

export interface BundleMeta {
  machineId?: string;
  release?: string;
  trigger: string;
  tag?: string;
  bay?: string;
  appSecret?: string;
}

export interface BackupResult {
  key: string;
  files: string[];
  rawBytes: number;
  storedBytes: number;
  tables: number;
  manifest: Manifest;
}

/** What a restore carries: each database downloaded, checked, and its key. */
export interface Fetched {
  manifest: Manifest;
  files: Array<{ path: string; local: string; inspection: Inspection }>;
  /** The APP_SECRET the backup holds, when it holds one and it checks out. */
  appSecret?: string;
  /** carried, absent (taken without one), or missing (its object is gone). */
  appSecretStatus: "carried" | "absent" | "missing";
}

import { NotRolledBackError } from "../errors/BayErrors.ts";
/** A restore that failed after setting the live files aside, and could not put them back. */
import { checkAppSecret } from "../helpers/appEnv.ts";

export { NotRolledBackError };

/**
 * Backups of one target: every SQLite database of an instance's `data/`
 * in one bundle under `<instance>/db/<stamp>[-<tag>]/`, each gzipped with
 * its checksum, and a signed manifest written last, so a bundle without
 * one is an upload that did not finish.
 */
export class BackupStore {
  public static readonly MANIFEST_FORMAT = 1;
  protected static readonly MANIFEST = "manifest.json";
  protected static readonly FILES = "files/";
  protected static readonly APP_SECRET = "app-secret";

  public static sha256Hex(value: string | Uint8Array): string {
    return createHash("sha256").update(value).digest("hex");
  }

  protected static safeRelPath(p: string): boolean {
    return (
      !!p &&
      !p.startsWith("/") &&
      !p.includes("\\") &&
      posix.normalize(p) === p &&
      p !== "." &&
      p !== ".." &&
      !p.startsWith("../")
    );
  }

  public readonly target: BackupTarget;
  protected readonly nowDate: () => Date;

  constructor(
    target: BackupTarget,
    nowDate: () => Date = () =>
      new Date(Math.round(performance.timeOrigin + performance.now())),
  ) {
    this.target = target;
    this.nowDate = nowDate;
  }

  public static dbPrefix(instance: string): string {
    return `${instance}/db/`;
  }

  // ------------------------------------------------------------- signing

  protected sign(manifest: Manifest): string {
    const { signature: _, ...rest } = manifest;
    return createHmac("sha256", this.target.signingKey)
      .update(JSON.stringify(rest))
      .digest("hex");
  }

  protected checkSignature(key: string, manifest: Manifest): void {
    const expected = Buffer.from(this.sign(manifest), "hex");
    const given = Buffer.from(manifest.signature ?? "", "hex");
    if (given.length !== expected.length || !timingSafeEqual(given, expected))
      throw new AlephaError(
        `${key} is not signed by this backup target's credentials: it was not written by a Bay holding them, so it is not restored`,
      );
  }

  // -------------------------------------------------------------- backup

  public async backup(
    app: string,
    env: string,
    instance: string,
    dataDir: string,
    meta: BundleMeta,
  ): Promise<BackupResult> {
    checkTag(meta.tag);
    const { files, skipped } = discoverSqlite(dataDir);
    if (!files.length)
      throw new AlephaError(
        `no database to back up: no SQLite file in ${dataDir}`,
      );
    if (meta.appSecret) checkAppSecret(meta.appSecret);
    const now = this.nowDate();
    const stamp = formatStamp(now) + (meta.tag ? `-${meta.tag}` : "");
    const prefix = `${BackupStore.dbPrefix(instance)}${stamp}/`;
    const manifest: Manifest = {
      format: BackupStore.MANIFEST_FORMAT,
      createdAt: now.toISOString(),
      app,
      env,
      instance,
      machineId: meta.machineId,
      release: meta.release,
      trigger: meta.trigger,
      tag: meta.tag,
      bay: meta.bay,
      files: [],
      skipped: skipped.length ? skipped : undefined,
    };
    const tmp = mkdtempSync(join(tmpdir(), "bay-backup-"));
    const uploaded: string[] = [];
    try {
      for (const [i, rel] of files.entries()) {
        const snap = join(tmp, `${i}.sqlite`);
        const inspection = snapshot(join(dataDir, ...rel.split("/")), snap);
        const packed = `${snap}.gz`;
        const { raw, sum } = await BackupStore.gzipFile(snap, packed);
        rmSync(snap, { force: true });
        const key = `${prefix}${BackupStore.FILES}${rel}.gz`;
        uploaded.push(key);
        const stored = await this.target.putFile(key, packed);
        rmSync(packed, { force: true });
        manifest.files.push({
          path: rel,
          key,
          rawBytes: raw,
          storedBytes: stored,
          sha256: sum,
          ...inspection,
        });
      }
      if (meta.appSecret) {
        const key = `${prefix}${BackupStore.APP_SECRET}`;
        uploaded.push(key);
        await this.target.put(key, meta.appSecret);
        manifest.appSecretSha256 = BackupStore.sha256Hex(meta.appSecret);
      }
      manifest.signature = this.sign(manifest);
      const body = JSON.stringify(manifest, null, 2);
      const key = `${prefix}${BackupStore.MANIFEST}`;
      uploaded.push(key);
      await this.target.put(key, body);
      return {
        key,
        files: manifest.files.map((f) => f.path),
        rawBytes: manifest.files.reduce((n, f) => n + f.rawBytes, 0),
        storedBytes:
          manifest.files.reduce((n, f) => n + f.storedBytes, 0) +
          Buffer.byteLength(body),
        tables: manifest.files.reduce((n, f) => n + f.tables, 0),
        manifest,
      };
    } catch (error) {
      // Leave no half bundle: delete what was uploaded, newest first.
      for (const key of uploaded.toReversed())
        await this.target.delete(key).catch(() => {});
      throw error;
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }

  // ---------------------------------------------------------------- list

  /** Complete backups and incomplete uploads of an instance, newest first. */
  public async listAll(
    instance: string,
  ): Promise<{ complete: BackupEntry[]; incomplete: BackupEntry[] }> {
    const prefix = BackupStore.dbPrefix(instance);
    const bundles = new Map<string, { entry: BackupEntry; done: boolean }>();
    for (const o of await this.target.list(prefix)) {
      const rest = o.key.slice(prefix.length);
      const slash = rest.indexOf("/");
      if (slash < 0) continue;
      const dir = rest.slice(0, slash);
      const inside = rest.slice(slash + 1);
      const stamp = parseStamp(dir);
      if (!stamp) continue;
      let b = bundles.get(dir);
      if (!b) {
        b = {
          entry: {
            key: `${prefix}${dir}/${BackupStore.MANIFEST}`,
            at: stamp.at,
            tag: stamp.tag,
            size: 0,
            files: 0,
            objects: [],
          },
          done: false,
        };
        bundles.set(dir, b);
      }
      b.entry.size += o.size;
      b.entry.objects.push(o.key);
      if (inside === BackupStore.MANIFEST) b.done = true;
      else if (inside.startsWith(BackupStore.FILES)) b.entry.files++;
    }
    const newestFirst = (a: BackupEntry, b: BackupEntry) =>
      b.at.getTime() - a.at.getTime() || b.key.localeCompare(a.key);
    const all = [...bundles.values()];
    return {
      complete: all
        .filter((b) => b.done)
        .map((b) => b.entry)
        .sort(newestFirst),
      incomplete: all
        .filter((b) => !b.done)
        .map((b) => b.entry)
        .sort(newestFirst),
    };
  }

  public async list(instance: string): Promise<BackupEntry[]> {
    return (await this.listAll(instance)).complete;
  }

  /** The newest complete backup taken at or before `at`. */
  public async latest(
    instance: string,
    at?: Date,
  ): Promise<BackupEntry | undefined> {
    return (await this.list(instance)).find((e) => !at || e.at <= at);
  }

  /** Resolve a key someone typed (a stamp folder, or a manifest key) for an instance. */
  public static resolveKey(instance: string, given: string): string {
    const prefix = BackupStore.dbPrefix(instance);
    let k = given.replace(/\/+$/, "");
    if (!k.includes("/")) k = `${prefix}${k}`;
    if (!k.startsWith(prefix))
      throw new AlephaError(
        `${given} is not a backup of ${instance} (its backups are under ${prefix})`,
      );
    const dir = k
      .slice(prefix.length)
      .replace(new RegExp(`/${BackupStore.MANIFEST}$`), "");
    if (dir.includes("/") || !parseStamp(dir))
      throw new AlephaError(`${given} is not a backup key`);
    return `${prefix}${dir}/${BackupStore.MANIFEST}`;
  }

  // --------------------------------------------------------------- fetch

  public async manifest(key: string): Promise<Manifest> {
    const body = await this.target.get(key);
    if (!body) throw new AlephaError(`${key} does not exist`);
    let man: Manifest;
    try {
      man = JSON.parse(Buffer.from(body).toString("utf8"));
    } catch (error) {
      throw new AlephaError(
        `${key} is not a manifest: ${(error as Error).message}`,
      );
    }
    if (man.format !== BackupStore.MANIFEST_FORMAT)
      throw new AlephaError(
        `${key} has manifest format ${man.format}, this Bay reads ${BackupStore.MANIFEST_FORMAT}`,
      );
    this.checkSignature(key, man);
    return man;
  }

  /**
   * Download every database of a backup into a temporary folder, each
   * checked against its manifest's checksum and SQLite's integrity check,
   * and its APP_SECRET against the manifest's. `cleanup` removes them.
   */
  public async fetch(
    key: string,
  ): Promise<{ fetched: Fetched; cleanup: () => void }> {
    const manifest = await this.manifest(key);
    const prefix = key.slice(0, -BackupStore.MANIFEST.length);
    if (!manifest.files?.length)
      throw new AlephaError(`${key} lists no database`);
    const dir = mkdtempSync(join(tmpdir(), "bay-restore-"));
    const cleanup = () => rmSync(dir, { recursive: true, force: true });
    try {
      const fetched: Fetched = {
        manifest,
        files: [],
        appSecretStatus: "absent",
      };
      const seen = new Set<string>();
      for (const [i, f] of manifest.files.entries()) {
        if (!BackupStore.safeRelPath(f.path) || seen.has(f.path))
          throw new AlephaError(`${key}: refusing file path "${f.path}"`);
        seen.add(f.path);
        if (f.key !== `${prefix}${BackupStore.FILES}${f.path}.gz`)
          throw new AlephaError(
            `${key}: refusing key "${f.key}" for ${f.path}`,
          );
        const local = join(dir, `${i}.sqlite`);
        const sum = await BackupStore.gunzipTo(
          await this.target.stream(f.key),
          local,
        );
        if (sum !== f.sha256)
          throw new AlephaError(
            `${f.key}: checksum mismatch (manifest ${f.sha256}, got ${sum})`,
          );
        const inspection = verify(local);
        if (!inspectionOk(inspection))
          throw new AlephaError(`${f.key} is corrupt: ${inspection.integrity}`);
        fetched.files.push({ path: f.path, local, inspection });
      }
      if (manifest.appSecretSha256) {
        const body = await this.target.get(
          `${prefix}${BackupStore.APP_SECRET}`,
        );
        if (!body) fetched.appSecretStatus = "missing";
        else {
          const value = Buffer.from(body).toString("utf8");
          checkAppSecret(value);
          if (BackupStore.sha256Hex(value) !== manifest.appSecretSha256)
            throw new AlephaError(
              `${prefix}${BackupStore.APP_SECRET} does not match the checksum its manifest records`,
            );
          fetched.appSecret = value;
          fetched.appSecretStatus = "carried";
        }
      }
      return { fetched, cleanup };
    } catch (error) {
      cleanup();
      throw error;
    }
  }

  // --------------------------------------------------------------- prune

  public async plan(
    instance: string,
    rules: RetentionRules,
    now = this.nowDate(),
  ): Promise<Decision[]> {
    const { complete, incomplete } = await this.listAll(instance);
    return planRetention(complete, incomplete, rules, now);
  }

  /**
   * Delete what the plan does not keep, each bundle's manifest first. Locked
   * objects under a bucket lock are skipped without failing the prune.
   */
  public async prune(
    instance: string,
    rules: RetentionRules,
    onLocked?: (entryKey: string, objectKey: string) => void,
  ): Promise<BackupEntry[]> {
    const removed: BackupEntry[] = [];
    for (const d of await this.plan(instance, rules)) {
      if (d.keep) continue;
      const objects = d.entry.objects.toSorted(
        (a, b) =>
          Number(b.endsWith(`/${BackupStore.MANIFEST}`)) -
          Number(a.endsWith(`/${BackupStore.MANIFEST}`)),
      );
      const deleted = await S3Target.deleteBackupObjects(this.target, objects, (key) =>
        onLocked?.(d.entry.key, key),
      );
      if (deleted) removed.push(d.entry);
    }
    return removed;
  }

  // ---------------------------------------------------------------- install

  protected static syncDir(dir: string): void {
    try {
      const fd = openSync(dir, "r");
      fsyncSync(fd);
      closeSync(fd);
    } catch {
      // not every filesystem syncs a folder
    }
  }

  protected static copySynced(src: string, dest: string): void {
    rmSync(dest, { force: true });
    copyFileSync(src, dest);
    const fd = openSync(dest, "r+");
    fsyncSync(fd);
    closeSync(fd);
  }

  protected static noSymlinkBetween(root: string, dir: string): void {
    const rel = relative(root, dir);
    if (rel === ".." || rel.startsWith(`..${sep}`))
      throw new AlephaError(`${dir} is outside ${root}`);
    let p = root;
    for (const part of rel ? rel.split(sep) : []) {
      p = join(p, part);
      if (!existsSync(p)) return;
      if (lstatSync(p).isSymbolicLink())
        throw new AlephaError(
          `${p} is a symlink: a restore never writes through one`,
        );
    }
  }

  protected static installOne(
    restored: string,
    live: string,
    now: Date,
  ): string | undefined {
    mkdirSync(dirname(live), { recursive: true });
    const tmp = `${live}.restoring`;
    BackupStore.copySynced(restored, tmp);
    let aside: string | undefined;
    const undo = (cause: Error): Error => {
      rmSync(tmp, { force: true });
      if (!aside) return cause;
      const errors: string[] = [];
      for (const suffix of ["", ...SQLITE_SIDECARS]) {
        try {
          if (existsSync(aside + suffix))
            renameSync(aside + suffix, live + suffix);
        } catch (error) {
          errors.push((error as Error).message);
        }
      }
      BackupStore.syncDir(dirname(live));
      return errors.length
        ? new NotRolledBackError(
            `${cause.message}; and putting the database back failed: ${errors.join("; ")}`,
          )
        : cause;
    };
    try {
      if (existsSync(live)) {
        aside = `${live}.before-restore-${formatStamp(now)}`;
        renameSync(live, aside);
        for (const suffix of SQLITE_SIDECARS)
          if (existsSync(live + suffix))
            renameSync(live + suffix, aside + suffix);
      }
      for (const suffix of SQLITE_SIDECARS)
        rmSync(live + suffix, { force: true });
      renameSync(tmp, live);
      BackupStore.syncDir(dirname(live));
      return aside;
    } catch (error) {
      throw undo(error as Error);
    }
  }

  /**
   * Install a fetched backup into `data/`: every database it holds, all or
   * none. Databases present that the backup does not hold are left as they
   * are, and named.
   */
  public static installBundle(
    fetched: Fetched,
    dataDir: string,
    now: Date = new Date(
      Math.round(performance.timeOrigin + performance.now()),
    ),
  ): { untouched: string[] } {
    const done: Array<{ live: string; aside?: string }> = [];
    for (const file of fetched.files) {
      const live = join(dataDir, ...file.path.split("/"));
      try {
        BackupStore.noSymlinkBetween(dataDir, dirname(live));
        const aside = BackupStore.installOne(file.local, live, now);
        done.push({ live, aside });
      } catch (error) {
        const failures: string[] = [];
        for (const d of done.toReversed()) {
          try {
            unlinkSync(d.live);
            if (d.aside)
              for (const suffix of ["", ...SQLITE_SIDECARS])
                if (existsSync(d.aside + suffix))
                  renameSync(d.aside + suffix, d.live + suffix);
          } catch (e) {
            failures.push((e as Error).message);
          }
        }
        if (failures.length || error instanceof NotRolledBackError)
          throw new NotRolledBackError(
            `${file.path}: ${(error as Error).message}${failures.length ? `; and putting back the databases already restored failed: ${failures.join("; ")}` : ""}`,
          );
        throw new AlephaError(`${file.path}: ${(error as Error).message}`);
      }
    }
    const inBundle = new Set(fetched.files.map((f) => f.path));
    return {
      untouched: discoverSqlite(dataDir).files.filter((p) => !inBundle.has(p)),
    };
  }

  // ------------------------------------------------------------------- gzip

  protected static hashing(hash: ReturnType<typeof createHash>) {
    return new Transform({
      transform(chunk, _enc, cb) {
        hash.update(chunk);
        cb(null, chunk);
      },
    });
  }

  protected static async gzipFile(
    src: string,
    dest: string,
  ): Promise<{ raw: number; sum: string }> {
    const hash = createHash("sha256");
    await pipeline(
      createReadStream(src),
      BackupStore.hashing(hash),
      createGzip(),
      createWriteStream(dest, { mode: 0o600, flags: "wx" }),
    );
    return { raw: statSync(src).size, sum: hash.digest("hex") };
  }

  protected static async gunzipTo(
    body: ReadableStream<Uint8Array>,
    dest: string,
  ): Promise<string> {
    const hash = createHash("sha256");
    await pipeline(
      Readable.fromWeb(body as any),
      createGunzip(),
      BackupStore.hashing(hash),
      createWriteStream(dest, { mode: 0o600, flags: "wx" }),
    );
    return hash.digest("hex");
  }
}
