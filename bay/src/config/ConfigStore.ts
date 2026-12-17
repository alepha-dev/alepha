import { Encrypter } from "age-encryption";
import { AlephaError } from "alepha";
import { $logger } from "alepha/logger";

import {
  type JsonObject,
  deletePath,
  getPath,
  setPath,
  splitPath,
} from "../helpers/colonPath.ts";
import {
  type BayConfig,
  MODULE_SHORTHANDS,
  SECRET_KEYS,
  configSchema,
} from "../schemas/configSchema.ts";
import { JsonFile } from "./JsonFile.ts";

export type ConfigListener = (
  next: BayConfig,
  previous: BayConfig | undefined,
) => Promise<void> | void;

/**
 * `config.json`, read, validated, edited by colon path and written back
 * atomically.
 *
 * Two views of the file: the **raw** object, what is written in it (what
 * `bay del` removes from, so a deleted key falls back to its default), and
 * the **effective** config, the raw one parsed with every default filled in
 * (what the daemon runs on and what `bay get` shows).
 *
 * In the daemon, `load()` keeps the current config and `onChange` listeners
 * hear every reload: a module reconciles to the new config without a
 * restart.
 */
export class ConfigStore {
  protected readonly log = $logger();
  protected readonly listeners: ConfigListener[] = [];
  protected path?: string;
  protected config?: BayConfig;

  /** The platform rules are checked against; a spec may pretend. */
  public platform: NodeJS.Platform = process.platform;

  public get current(): BayConfig {
    if (!this.config) {
      throw new AlephaError("config.json is not loaded");
    }
    return this.config;
  }

  public onChange(listener: ConfigListener): void {
    this.listeners.push(listener);
  }

  /**
   * Load `path` as the daemon's config. Later `reload()` calls read the same
   * file.
   */
  public async load(path: string): Promise<BayConfig> {
    this.path = path;
    this.config = this.parse(await this.readRaw(path));
    return this.config;
  }

  /**
   * The config at `path`: the loaded one when it was loaded from there (the
   * daemon, whose running config a doctor check must not reset), else
   * `path` loaded now.
   */
  public async ensure(path: string): Promise<BayConfig> {
    if (this.config && this.path === path) return this.config;
    return await this.load(path);
  }

  /**
   * Read the file again and tell every listener, when it changed. A file
   * that no longer validates is refused and the running config kept.
   */
  public async reload(): Promise<BayConfig> {
    if (!this.path) {
      throw new AlephaError("config.json is not loaded");
    }
    const previous = this.config;
    const next = this.parse(await this.readRaw(this.path));
    this.config = next;
    if (JSON.stringify(previous) !== JSON.stringify(next)) {
      for (const listener of this.listeners) {
        try {
          await listener(next, previous);
        } catch (error) {
          this.log.error("a config listener failed", error);
        }
      }
    }
    return next;
  }

  public async readRaw(path: string): Promise<JsonObject> {
    const raw = await JsonFile.read(path);
    if (raw === undefined) {
      return {};
    }
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      throw new AlephaError(`${path} must hold a JSON object`);
    }
    return raw as JsonObject;
  }

  /**
   * The effective config of a raw one, or an error naming every problem.
   */
  public parse(raw: JsonObject): BayConfig {
    const result = configSchema.safeParse(raw);
    if (!result.success) {
      const problems = result.error.issues
        .map((issue) => `${issue.path.join(":") || "(root)"}: ${issue.message}`)
        .join("; ");
      throw new AlephaError(`config.json is not valid: ${problems}`);
    }
    const config = result.data;
    if (this.platform === "darwin" && config.apps.enabled) {
      throw new AlephaError(
        "apps:enabled: apps run on Linux only; on macOS Bay runs metrics and runners",
      );
    }
    if (
      process.getuid?.() === 0 &&
      config.runners.enabled &&
      !config.runners.user
    ) {
      throw new AlephaError(
        "runners:user: as root, agent jobs need an unprivileged user to run as (bay set runners:user bay-runner)",
      );
    }
    ConfigStore.checkKeyIsolation(config);
    if (config.apps.backup.hostRecipient) {
      try {
        new Encrypter().addRecipient(config.apps.backup.hostRecipient);
      } catch (error) {
        throw new AlephaError(
          `apps:backup:hostRecipient: ${(error as Error).message}`,
        );
      }
    }
    if (config.runners.user === "root") {
      throw new AlephaError("runners:user: an agent job never runs as root");
    }
    return config;
  }

  /** `apps` alone means `apps:enabled`. */
  public resolveKey(key: string): string {
    splitPath(key);
    return MODULE_SHORTHANDS.includes(key) ? `${key}:enabled` : key;
  }

  public isSecret(key: string): boolean {
    return SECRET_KEYS.includes(key);
  }

  /**
   * Set `key` and write the file, validating the whole result first: a
   * value the schema refuses leaves the file as it was.
   */
  public async set(
    path: string,
    key: string,
    value: unknown,
  ): Promise<BayConfig> {
    const resolved = this.resolveKey(key);
    const next = setPath(await this.readRaw(path), resolved, value);
    const config = this.parse(next);
    await JsonFile.write(path, next);
    return config;
  }

  /** Remove `key` from the file, so it falls back to its default. */
  public async del(path: string, key: string): Promise<BayConfig> {
    const resolved = this.resolveKey(key);
    const next = deletePath(await this.readRaw(path), resolved);
    const config = this.parse(next);
    await JsonFile.write(path, next);
    return config;
  }

  /**
   * Replace the whole file (Lore's remote sync), validated first.
   */
  public async replace(path: string, raw: JsonObject): Promise<BayConfig> {
    const config = this.parse(raw);
    await JsonFile.write(path, raw);
    return config;
  }

  public get(config: BayConfig, key?: string): unknown {
    if (!key) {
      return config;
    }
    return getPath(config, this.resolveKey(key));
  }

  /**
   * A copy of `value` (found at `key`, or the whole config) with every secret
   * replaced by a mask that keeps its first four characters.
   */
  public mask(value: unknown, key = ""): unknown {
    if (key && this.isSecret(key)) {
      return typeof value === "string" && value.length > 0
        ? `${value.slice(0, 4)}…`
        : value;
    }
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      const out: JsonObject = {};
      for (const [name, child] of Object.entries(value)) {
        out[name] = this.mask(child, key ? `${key}:${name}` : name);
      }
      return out;
    }
    return value;
  }
  protected static sameBucketPrefixes(a: string, b: string): boolean {
    const x = `${a.replace(/^\/+|\/+$/g, "")}/`;
    const y = `${b.replace(/^\/+|\/+$/g, "")}/`;
    return x.startsWith(y) || y.startsWith(x);
  }

  /**
   * The backup credentials are never an app's: every app holding the storage
   * key could otherwise delete every backup on the machine. Nor may the two
   * share a bucket under overlapping prefixes, where an app's uploads would
   * land among the backups.
   */
  public static checkKeyIsolation(config: BayConfig): void {
    const backup = config.apps.backup;
    const storage = config.apps.storage;
    if (backup.target === "dir") {
      if (backup.path && !backup.path.startsWith("/"))
        throw new AlephaError(
          `apps:backup:path: ${backup.path} is not an absolute path`,
        );
      const data = config.apps.dataDir?.replace(/\/+$/, "");
      if (
        backup.path &&
        data &&
        (`${backup.path.replace(/\/+$/, "")}/`.startsWith(`${data}/`) ||
          `${data}/`.startsWith(`${backup.path.replace(/\/+$/, "")}/`))
      )
        throw new AlephaError(
          `apps:backup:path: ${backup.path} overlaps apps:dataDir (${data}): backups go on another disk than the data they keep`,
        );
      return;
    }
    if (backup.target !== "s3" || !storage.bucket) return;
    if (backup.accessKeyId && backup.accessKeyId === storage.accessKeyId)
      throw new AlephaError(
        "apps:backup:accessKeyId: this is also the apps' storage key (apps:storage:accessKeyId), and an app holding it could delete every backup: mint a separate key for backups",
      );
    if (
      backup.bucket === storage.bucket &&
      (backup.endpoint ?? "") === (storage.endpoint ?? "") &&
      ConfigStore.sameBucketPrefixes(backup.prefix, storage.prefix)
    )
      throw new AlephaError(
        `apps:storage:prefix: the apps' uploads and the backups share bucket ${storage.bucket} under overlapping prefixes (${storage.prefix}, ${backup.prefix}): give them distinct prefixes, or distinct buckets`,
      );
  }
}
