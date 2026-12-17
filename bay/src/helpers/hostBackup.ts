import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

import { Decrypter, Encrypter } from "age-encryption";
import { AlephaError } from "alepha";

import { AppStore } from "../apps/AppStore.ts";
import {
  type BackupTarget,
  DirTarget,
  S3Target,
} from "../backups/BackupTarget.ts";
import type { BayPathSet } from "../core/BayPaths.ts";
import { assertSafeTarPath, extractHostTar } from "./hostTar.ts";
import { type RetentionRules } from "./retention.ts";

export const HOST_PREFIX = "host/";
export const HOST_SUFFIX = ".tar.age";
export const HOST_MANIFEST_SUFFIX = ".tar.age.json";
const HOST_BASE = /^(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}(?:\.\d+)?Z)$/;

/** Fixed retention for host backups: 30 daily + 12 monthly (#Q5434). */
export const HOST_RETENTION: RetentionRules = {
  keep: 0,
  hourly: 0,
  daily: 30,
  weekly: 0,
  monthly: 12,
  yearly: 0,
  maxAge: 0,
  keepPreDeploy: 0,
  keepTagged: true,
  timezone: "UTC",
};

export const DEFAULT_DEBOUNCE_MILLIS = 10 * 60_000;

export interface HostBackupFileEntry {
  path: string;
  size: number;
  sha256: string;
}

export interface HostBackupManifest {
  at: string;
  trigger: string;
  recipient: string;
  bytes: number;
  storedBytes: number;
  sha256: string;
  files: HostBackupFileEntry[];
  signature: string;
}

export const signManifest = (
  m: Omit<HostBackupManifest, "signature">,
  key: Buffer,
): string =>
  createHmac("sha256", key)
    .update(
      JSON.stringify([
        m.at,
        m.trigger,
        m.recipient,
        m.bytes,
        m.storedBytes,
        m.sha256,
        m.files,
      ]),
    )
    .digest("hex");

export const parseHostBackupKey = (
  fullKey: string,
):
  | { backupKey: string; isManifest: boolean; at: Date; iso: string }
  | undefined => {
  if (!fullKey.startsWith(HOST_PREFIX)) return undefined;
  const rel = fullKey.slice(HOST_PREFIX.length);
  if (rel.includes("/")) return undefined;
  let isManifest = false;
  let base: string;
  let backupKey: string;
  if (rel.endsWith(HOST_MANIFEST_SUFFIX)) {
    isManifest = true;
    base = rel.slice(0, -HOST_MANIFEST_SUFFIX.length);
    backupKey = fullKey.slice(0, -".json".length);
  } else if (rel.endsWith(HOST_SUFFIX)) {
    base = rel.slice(0, -HOST_SUFFIX.length);
    backupKey = fullKey;
  } else {
    return undefined;
  }
  const m = HOST_BASE.exec(base);
  if (!m) return undefined;
  const iso = m[1]!.replace(/T(\d\d)-(\d\d)-(\d\d)/, "T$1:$2:$3");
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return undefined;
  return { backupKey, isManifest, at, iso };
};

export interface CollectedHostFile {
  path: string;
  data: Uint8Array;
  size: number;
  sha256: string;
}

const sha256 = (data: Uint8Array): string =>
  createHash("sha256").update(data).digest("hex");

const readRegularFile = (
  filePath: string,
  archivePath: string,
): CollectedHostFile | undefined => {
  try {
    const st = lstatSync(filePath);
    if (!st.isFile()) return undefined;
    const data = new Uint8Array(readFileSync(filePath));
    return {
      path: archivePath,
      data,
      size: data.length,
      sha256: sha256(data),
    };
  } catch {
    return undefined;
  }
};

const walkRegularFiles = (
  rootDir: string,
  archivePrefix: string,
  shouldSkipDir: (relDir: string, name: string) => boolean,
  out: CollectedHostFile[],
): void => {
  if (!existsSync(rootDir)) return;
  try {
    if (!lstatSync(rootDir).isDirectory()) return;
  } catch {
    return;
  }
  const walk = (absDir: string, relDir: string) => {
    let entries: string[];
    try {
      entries = readdirSync(absDir).sort();
    } catch {
      return;
    }
    for (const name of entries) {
      const abs = join(absDir, name);
      const rel = relDir ? `${relDir}/${name}` : name;
      let st;
      try {
        st = lstatSync(abs);
      } catch {
        continue;
      }
      // Regular files and real directories only: skip symlinks, sockets (e.g. Caddy admin.sock), FIFOs, devices.
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        if (shouldSkipDir(rel, name)) continue;
        walk(abs, rel);
        continue;
      }
      if (!st.isFile()) continue;
      let data: Uint8Array;
      try {
        data = new Uint8Array(readFileSync(abs));
      } catch {
        // Transient temp file (e.g. .env.tmp, token.next) vanished mid-walk.
        continue;
      }
      out.push({
        path: `${archivePrefix}/${rel}`,
        data,
        size: data.length,
        sha256: sha256(data),
      });
    }
  };
  walk(rootDir, "");
};

/**
 * Collect every host configuration and secret file Bay backs up (#Q5434):
 * - `config.json` and `state.json`
 * - `apps/<segment>/.env` (never `data/`, `releases/`, or `storage/`)
 * - `stacks/<project>/...` (excluding `.backups/`, `revisions/.incoming-*`, `revisions/.dry-run`)
 * - `ingress/...` (regular files only, skipping Unix sockets such as `admin.sock`)
 */
export const collectHostFiles = (
  paths: BayPathSet,
  appsRoot: string,
): CollectedHostFile[] => {
  const files: CollectedHostFile[] = [];

  const cfg = readRegularFile(paths.config, "config.json");
  if (cfg) files.push(cfg);
  const st = readRegularFile(paths.state, "state.json");
  if (st) files.push(st);

  // apps/<segment>/.env only (never data/ or releases/)
  const appsDir = join(appsRoot, "apps");
  if (existsSync(appsDir)) {
    try {
      if (lstatSync(appsDir).isDirectory()) {
        for (const segment of readdirSync(appsDir).sort()) {
          const segDir = join(appsDir, segment);
          try {
            const segStat = lstatSync(segDir);
            if (!segStat.isDirectory() || segStat.isSymbolicLink()) continue;
          } catch {
            continue;
          }
          const envFile = readRegularFile(
            join(segDir, ".env"),
            `apps/${segment}/.env`,
          );
          if (envFile) files.push(envFile);
        }
      }
    } catch {
      // unreadable appsDir
    }
  }

  // stacks/<project>/... excluding .backups, revisions/.incoming-*, revisions/.dry-run
  walkRegularFiles(
    join(appsRoot, "stacks"),
    "stacks",
    (rel, name) => {
      if (name === ".backups") return true;
      const parts = rel.split("/");
      // <project>/revisions/.incoming-* or <project>/revisions/.dry-run
      if (
        parts.length === 3 &&
        parts[1] === "revisions" &&
        (name.startsWith(".incoming-") || name === ".dry-run")
      ) {
        return true;
      }
      return false;
    },
    files,
  );

  // ingress/... regular files only
  walkRegularFiles(join(appsRoot, "ingress"), "ingress", () => false, files);

  return files.sort((a, b) => a.path.localeCompare(b.path));
};

export const encryptHostTar = async (
  tar: Uint8Array,
  recipient: string,
): Promise<Uint8Array> => {
  const encrypter = new Encrypter();
  encrypter.addRecipient(recipient);
  return encrypter.encrypt(tar);
};

export const decryptHostTar = async (
  ciphertext: Uint8Array,
  identityText: string,
): Promise<Uint8Array> => {
  const decrypter = new Decrypter();
  const lines = identityText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
  if (!lines.length) {
    throw new AlephaError("identity file contains no age secret key");
  }
  for (const line of lines) {
    decrypter.addIdentity(line);
  }
  return decrypter.decrypt(ciphertext, "uint8array");
};

const isAllowedHostArchivePath = (path: string): boolean => {
  if (path === "config.json" || path === "state.json") return true;
  if (path.startsWith("stacks/") || path.startsWith("ingress/")) return true;
  if (/^apps\/[^/]+\/\.env$/.test(path)) return true;
  return false;
};

const ensureDir0700 = (dir: string): void => {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
};

const writeFile0600 = (file: string, data: Uint8Array | string): void => {
  ensureDir0700(dirname(file));
  writeFileSync(file, data, { mode: 0o600 });
  chmodSync(file, 0o600);
};

/**
 * Restore a decrypted host backup tar onto the local filesystem (#Q5434):
 * - refuses to overwrite existing `config.json` or `state.json` unless `force`
 * - writes every directory with mode `0700` and every file with mode `0600`
 * - resets `release`, `replicas`, and `slot` in restored `state.json` for any
 *   non-image, non-static app whose `<appsRoot>/apps/<segment>/current` does
 *   not exist on disk, so `bay stacks deploy` marks it pending instead of
 *   crashing on ENOENT
 */
export const restoreHostTar = (
  tar: Uint8Array,
  paths: BayPathSet,
  options: { force?: boolean } = {},
): { files: string[]; resetApps: string[]; appsRoot: string } => {
  if (!options.force && (existsSync(paths.config) || existsSync(paths.state))) {
    throw new AlephaError(
      `refusing to overwrite existing ${paths.config} or ${paths.state}: pass --force to replace`,
    );
  }
  const entries = extractHostTar(tar);
  if (!entries.length) {
    throw new AlephaError("host backup archive is empty");
  }
  for (const entry of entries) {
    const safe = assertSafeTarPath(entry.path);
    if (!isAllowedHostArchivePath(safe)) {
      throw new AlephaError(
        `refusing unexpected path in host backup: "${safe}"`,
      );
    }
  }

  // Determine appsRoot from the backup's config.json if it declares a custom apps.dataDir.
  let appsRoot = paths.dataDir;
  const configEntry = entries.find((e) => e.path === "config.json");
  if (configEntry) {
    try {
      const parsedCfg = JSON.parse(
        new TextDecoder().decode(configEntry.data),
      ) as { apps?: { dataDir?: unknown } };
      if (
        typeof parsedCfg.apps?.dataDir === "string" &&
        parsedCfg.apps.dataDir.trim()
      ) {
        appsRoot = parsedCfg.apps.dataDir;
      }
    } catch {
      // let Bay validate config.json on start
    }
  }

  const restored: string[] = [];
  const resetApps: string[] = [];

  for (const entry of entries) {
    if (entry.path === "config.json") {
      writeFile0600(paths.config, entry.data);
      restored.push(entry.path);
      continue;
    }
    if (entry.path === "state.json") {
      continue; // written last, after resetting missing-release apps
    }
    const dest = join(appsRoot, ...entry.path.split("/"));
    writeFile0600(dest, entry.data);
    restored.push(entry.path);
  }

  const stateEntry = entries.find((e) => e.path === "state.json");
  if (stateEntry) {
    let rawText = new TextDecoder().decode(stateEntry.data);
    try {
      const parsed = JSON.parse(rawText) as {
        apps?: Record<string, Record<string, unknown>>;
      };
      if (parsed.apps && typeof parsed.apps === "object") {
        for (const [key, rec] of Object.entries(parsed.apps)) {
          if (!rec || typeof rec !== "object") continue;
          if (rec.static === true || rec.runtime === "image") continue;
          const name = typeof rec.name === "string" ? rec.name : undefined;
          const env = typeof rec.env === "string" ? rec.env : undefined;
          if (!name || !env) continue;
          const currentLink = join(
            appsRoot,
            "apps",
            AppStore.instanceSegment(name, env),
            "current",
          );
          if (!existsSync(currentLink)) {
            rec.release = "";
            delete rec.replicas;
            delete rec.slot;
            resetApps.push(key);
          }
        }
        rawText = `${JSON.stringify(parsed, null, 2)}\n`;
      }
    } catch {
      // preserve raw bytes if unparseable
    }
    writeFile0600(paths.state, rawText);
    restored.push("state.json");
  }

  return { files: restored.sort(), resetApps: resetApps.sort(), appsRoot };
};

/**
 * Verify a host backup's signed manifest and ciphertext sha256, and return its
 * encrypted `.tar.age` bytes from `target`.
 */
export const fetchVerifiedHostBackup = async (
  target: BackupTarget,
  key?: string,
): Promise<{
  key: string;
  manifest: HostBackupManifest;
  ciphertext: Uint8Array;
}> => {
  let chosen = key;
  if (!chosen) {
    const objects = await target.list(HOST_PREFIX);
    const manifests = objects
      .map((o) => parseHostBackupKey(o.key))
      .filter((p): p is NonNullable<typeof p> => Boolean(p?.isManifest))
      .sort((a, b) => b.at.getTime() - a.at.getTime());
    chosen = manifests[0]?.backupKey;
  }
  if (!chosen) {
    throw new AlephaError("no host backup found in target");
  }
  if (!chosen.startsWith(HOST_PREFIX) || !chosen.endsWith(HOST_SUFFIX)) {
    throw new AlephaError(`${chosen} is not a host backup key`);
  }
  const manifestBytes = await target.get(`${chosen}.json`);
  if (!manifestBytes) {
    throw new AlephaError(`${chosen} has no manifest: refused`);
  }
  const manifest = JSON.parse(
    new TextDecoder().decode(manifestBytes),
  ) as HostBackupManifest;
  const want = Buffer.from(signManifest(manifest, target.signingKey), "hex");
  const got = Buffer.from(String(manifest.signature ?? ""), "hex");
  if (got.length !== want.length || !timingSafeEqual(got, want)) {
    throw new AlephaError(
      `${chosen}'s manifest is not signed with this target's key: refused`,
    );
  }
  const ciphertext = await target.get(chosen);
  if (!ciphertext) {
    throw new AlephaError(`${chosen} does not exist in target`);
  }
  if (sha256(ciphertext) !== manifest.sha256) {
    throw new AlephaError(
      `${chosen} does not match its manifest checksum: refused`,
    );
  }
  return { key: chosen, manifest, ciphertext };
};

/** Build a BackupTarget directly from a parsed config (for offline local restore). */
export const targetFromConfig = (config: {
  apps: {
    backup: {
      target: "s3" | "dir";
      path?: string;
      endpoint?: string;
      bucket?: string;
      prefix: string;
      region: string;
      accessKeyId?: string;
      secretAccessKey?: string;
      signingKey?: string;
    };
  };
}): BackupTarget | undefined => {
  const b = config.apps.backup;
  if (
    b.target === "s3" &&
    b.endpoint &&
    b.bucket &&
    b.accessKeyId &&
    b.secretAccessKey
  ) {
    return new S3Target({
      endpoint: b.endpoint,
      bucket: b.bucket,
      prefix: b.prefix,
      region: b.region,
      accessKeyId: b.accessKeyId,
      secretAccessKey: b.secretAccessKey,
      signingKey: b.signingKey,
    });
  }
  if (b.target === "dir" && b.path) {
    return new DirTarget(b.path);
  }
  return undefined;
};
