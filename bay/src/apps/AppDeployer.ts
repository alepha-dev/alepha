import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";

import { AlephaError, $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { HeadersFileReader } from "alepha/server/static";

import {
  checkAppSecret,
  loadEnvFile,
  refuseBayOwned,
  stackBringsDatabase,
  writeEnvFile,
} from "../helpers/appEnv.ts";
import {
  type AppManifest,
  isStatic,
  loadManifest,
  PUBLIC_DIR,
} from "../helpers/manifest.ts";
import { untar } from "../helpers/untar.ts";
import { type AppRecord, type AppVolume, AppStore } from "./AppStore.ts";
import { DockerClient } from "./DockerClient.ts";

export interface DeployOptions {
  /** Bay's apps root: instances live under `<root>/apps`. */
  root: string;
  artifact: string;
  name?: string;
  env: string;
  /** Canonical first; empty keeps the instance's, else `<name>[-<env>].<baseDomain>`. */
  domains?: string[];
  baseDomain?: string;
  slice?: string;
  /** The app's own env vars, merged into its `.env` before it starts. */
  secrets?: Record<string, string>;
  /** A key for an instance that has none: the one Lore holds for this copy. */
  appSecretCandidate?: string;
  /** How many replicas it runs from now on; else the count it ran at. */
  replicas?: number;
}

export interface DeployResult {
  app: AppRecord;
  manifest: AppManifest;
  release: string;
  /** The release served before, empty on a first deploy. */
  previous?: string;
  databasePath?: string;
  databaseCreated: boolean;
  /** "kept", "minted" or "lore"; empty for a static site. */
  secretSource?: string;
}

export interface ImageDeployOptions {
  root: string;
  name: string;
  env: string;
  domains?: string[];
  baseDomain?: string;
  /** `ref@sha256:...`: by digest only, so a rollback returns to exactly what it replaced. */
  image: string;
  containerPort: number;
  healthPath?: string;
  /** Docker named volumes: `/target`, `name:/target` or `name:/target:ro`; omitted keeps the ones it had. */
  volumes?: Array<string | AppVolume>;
  secrets?: Record<string, string>;
  replicas?: number;
}

/** An instance's `.env` as it was before an image deploy, to put back when it fails. */
export interface EnvSnapshot {
  path: string;
  exists: boolean;
  content?: string;
}

export interface ImageDeployResult {
  app: AppRecord;
  previous?: AppRecord;
  previousEnv: EnvSnapshot;
}

/**
 * Turns an artifact into a registered instance: unpacked into a fresh
 * release, its manifest validated, its `.env` provisioned, `current`
 * swapped. It does not start it: starting is what needs a health check
 * around it.
 */
export class AppDeployer {
  /** A name or an env Bay puts in a path, a container name and a domain. */
  public static readonly NAME_PATTERN =
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
  public static readonly KEEP_RELEASES = 3;
  /** A Docker named volume's name. */
  public static readonly VOLUME_NAME_PATTERN =
    /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
  /** The `.env` keys only an archive app uses, dropped when it becomes an image app. */
  public static readonly ARCHIVE_ONLY_ENV_KEYS = [
    "SERVER_HOST",
    "SERVER_PORT",
    "DATA_DIR",
    "STORAGE_PATH",
  ] as const;
  public static readonly SECRET_KEPT = "kept";
  public static readonly SECRET_MINTED = "minted";
  public static readonly SECRET_FROM_LORE = "lore";

  public static instanceDir(root: string, name: string, env: string): string {
    return join(root, "apps", AppStore.instanceSegment(name, env));
  }

  protected static normalizeVolumeTarget(target: string, raw: string): string {
    if (!target.startsWith("/")) {
      throw new AlephaError(
        `volume "${raw}": target path "${target}" must be an absolute path`,
      );
    }
    const normalized = target.replace(/\/+$/, "");
    if (!normalized || normalized === "/") {
      throw new AlephaError(`volume "${raw}": cannot mount over "/"`);
    }
    const segments = normalized.split("/");
    if (
      normalized.includes("//") ||
      segments.includes("..") ||
      segments.includes(".")
    ) {
      throw new AlephaError(
        `volume "${raw}": target path "${target}" must not contain ".", ".." or empty segments`,
      );
    }
    if (/[\x00-\x1f\x7f]/.test(normalized)) {
      throw new AlephaError(
        `volume "${raw}": target path contains control characters`,
      );
    }
    return normalized;
  }

  protected static checkVolumeName(volName: string, label: string): void {
    if (volName.startsWith("/") || volName.startsWith(".")) {
      throw new AlephaError(
        `volume "${label}": host bind paths are not allowed; use a Docker named volume or a bare target path (e.g. /data)`,
      );
    }
    if (!AppDeployer.VOLUME_NAME_PATTERN.test(volName)) {
      throw new AlephaError(
        `volume "${label}": volume name "${volName}" must start with a letter or digit and use only letters, digits, "_", "." or "-"`,
      );
    }
  }

  /**
   * Parse one `--volume` specification for an image app:
   * - `/data`: auto-named `bay-<name>-<env>-data`, mounted at `/data`
   * - `my-vol:/data` or `my-vol:/data:ro`: a named Docker volume at `/data`
   *
   * Host bind paths (a volume name starting with `/` or `.`) are refused.
   */
  public static parseVolumeSpec(
    raw: string | AppVolume,
    name: string,
    env: string,
  ): AppVolume {
    if (typeof raw !== "string") {
      const label = `${raw.name}:${raw.target}`;
      AppDeployer.checkVolumeName(raw.name, label);
      const target = AppDeployer.normalizeVolumeTarget(raw.target, label);
      return {
        name: raw.name,
        target,
        ...(raw.readOnly ? { readOnly: true } : {}),
      };
    }
    const trimmed = raw.trim();
    if (!trimmed) throw new AlephaError("volume specification is empty");
    const parts = trimmed.split(":");
    if (parts.length === 1) {
      const target = AppDeployer.normalizeVolumeTarget(parts[0]!, trimmed);
      const slug = target
        .replace(/^\/+/, "")
        .replace(/[^a-zA-Z0-9_.-]+/g, "-")
        .replace(/^-+|-+$/g, "");
      const volName = `bay-${AppStore.instanceSegment(name, env)}-${slug || "vol"}`;
      if (!AppDeployer.VOLUME_NAME_PATTERN.test(volName)) {
        throw new AlephaError(
          `volume "${trimmed}": derived volume name "${volName}" is too long or invalid; pass an explicit name:<target>`,
        );
      }
      return { name: volName, target };
    }
    if (parts.length === 2 || parts.length === 3) {
      const [volName, rawTarget, mode] = parts as [string, string, string?];
      if (!volName) {
        throw new AlephaError(
          `volume "${trimmed}": missing volume name before ":"`,
        );
      }
      AppDeployer.checkVolumeName(volName, trimmed);
      const target = AppDeployer.normalizeVolumeTarget(rawTarget, trimmed);
      if (mode !== undefined && mode !== "ro" && mode !== "rw") {
        throw new AlephaError(
          `volume "${trimmed}": mode "${mode}" must be "ro" or "rw"`,
        );
      }
      return {
        name: volName,
        target,
        ...(mode === "ro" ? { readOnly: true } : {}),
      };
    }
    throw new AlephaError(
      `volume "${trimmed}": expected /target, name:/target, or name:/target:ro`,
    );
  }

  /** Parse every `--volume`, refusing two on the same target. */
  public static parseVolumes(
    raws: Array<string | AppVolume>,
    name: string,
    env: string,
  ): AppVolume[] {
    const seen = new Set<string>();
    const out: AppVolume[] = [];
    for (const raw of raws) {
      const parsed = AppDeployer.parseVolumeSpec(raw, name, env);
      if (seen.has(parsed.target)) {
        throw new AlephaError(
          `volume target "${parsed.target}" was specified more than once`,
        );
      }
      seen.add(parsed.target);
      out.push(parsed);
    }
    return out;
  }

  /**
   * Whether two apps' containers would share a name: their own, or one's
   * blue/green candidate (`<name>-next`) and the other's own. `shop/prod`'s
   * candidate is `shop/prod-next`'s container, and creating a candidate
   * force-removes whatever holds its name.
   */
  public static namesCollide(a: string, b: string): boolean {
    return (
      DockerClient.containerName(a) === DockerClient.containerName(b) ||
      DockerClient.candidateName(a) === DockerClient.containerName(b) ||
      DockerClient.containerName(a) === DockerClient.candidateName(b)
    );
  }

  /** `acme` for production, `acme-staging` otherwise. */
  public static subdomain(name: string, env: string): string {
    return !env || env === "production" ? name : `${name}-${env}`;
  }

  /** A free loopback port, never one an app already holds. */
  public static async allocatePort(used: Set<number>): Promise<number> {
    for (let attempt = 0; attempt < 50; attempt++) {
      const port = await new Promise<number>((resolve, reject) => {
        const server = createServer();
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => {
          const address = server.address();
          server.close(() =>
            resolve(typeof address === "object" && address ? address.port : 0),
          );
        });
      });
      if (port && !used.has(port)) return port;
    }
    throw new AlephaError("no free port found");
  }

  protected static releaseName(instance: string, iso: string): string {
    // 2026-12-13-104512.123, UTC: sorts in deploy order.
    const base = `${iso.slice(0, 10)}-${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 23)}`;
    const dir = join(instance, "releases");
    if (!existsSync(join(dir, base))) return base;
    for (let i = 2; i < 100; i++) {
      if (!existsSync(join(dir, `${base}-${i}`))) return `${base}-${i}`;
    }
    return base;
  }

  /** Point `current` at a release, atomically. */
  public static swapRelease(instance: string, release: string): void {
    const current = join(instance, "current");
    const tmp = `${current}.tmp`;
    rmSync(tmp, { force: true });
    symlinkSync(join("releases", release), tmp);
    renameSync(tmp, current);
  }

  /**
   * `_headers` in the public folder must parse: a release whose headers Bay's
   * proxy cannot read is refused here, not at the first request.
   */
  protected static checkHeaders(release: string): void {
    const path = join(release, PUBLIC_DIR, "_headers");
    if (!existsSync(path)) return;
    try {
      new HeadersFileReader().read(
        readFileSync(path, "utf8"),
        `${PUBLIC_DIR}/_headers`,
      );
    } catch (error) {
      throw new AlephaError(
        `refusing the release: ${(error as Error).message}`,
      );
    }
  }

  protected readonly store = $inject(AppStore);
  protected readonly dateTime = $inject(DateTimeProvider);

  /**
   * A name Bay can use: the pattern, or a stack's app service
   * (`<stack>.<service>`) its stack deploy recorded, deployed into.
   */
  protected usableName(
    what: "name" | "env",
    value: string,
    env: string,
  ): boolean {
    if (AppDeployer.NAME_PATTERN.test(value)) return true;
    return (
      what === "name" &&
      this.store.get(AppStore.appKey(value, env))?.serviceKind === "app"
    );
  }

  public async run(opts: DeployOptions): Promise<DeployResult> {
    mkdirSync(join(opts.root, "apps"), { recursive: true, mode: 0o755 });
    const staging = join(
      opts.root,
      `.unpack-${randomBytes(6).toString("hex")}`,
    );
    mkdirSync(staging, { mode: 0o755 });
    let placed: string | undefined;
    try {
      try {
        await untar(opts.artifact, staging);
      } catch (error) {
        throw new AlephaError(`unpack: ${(error as Error).message}`);
      }
      const manifest = loadManifest(staging, opts.slice);
      AppDeployer.checkHeaders(staging);

      const name = opts.name || manifest.name;
      if (!name)
        throw new AlephaError(
          "the artifact declares no project name and no name was given",
        );
      for (const [what, value] of [
        ["name", name],
        ["env", opts.env],
      ] as const) {
        if (!this.usableName(what, value, opts.env)) {
          throw new AlephaError(
            `the ${what} "${value}" is not one Bay can use: lowercase letters, digits and inner dashes, 63 at most`,
          );
        }
      }
      const key = AppStore.appKey(name, opts.env);
      const existing = this.store.get(key);
      if (existing?.runtime === "image") {
        throw new AlephaError(
          `${key} runs an image; remove it before deploying an archive under the same name`,
        );
      }

      let domains = opts.domains?.length
        ? opts.domains
        : (existing?.domains ?? []);
      // A stack's app service is routed by its stack: none is fine.
      if (!domains.length && !existing?.stack) {
        if (!opts.baseDomain)
          throw new AlephaError(
            "no domain given and no apps:baseDomain configured",
          );
        domains = [
          `${AppDeployer.subdomain(name, opts.env)}.${opts.baseDomain}`,
        ];
      }
      domains = domains.map((d) => d.toLowerCase());
      if (new Set(domains).size !== domains.length)
        throw new AlephaError("a domain was given twice");
      for (const host of domains) {
        const owner = this.store.claimedBy(host);
        if (owner && owner !== key) {
          throw new AlephaError(
            `domain ${host} is already served by ${owner}; pass another domain, or remove that app first`,
          );
        }
      }
      const clash = this.store
        .list()
        .find(
          (a) =>
            AppStore.appKey(a.name, a.env) !== key &&
            AppDeployer.namesCollide(AppStore.appKey(a.name, a.env), key),
        );
      if (clash) {
        throw new AlephaError(
          `${key} would share its container name with ${AppStore.appKey(clash.name, clash.env)}; rename one of them`,
        );
      }
      if (
        isStatic(manifest) &&
        opts.secrets &&
        Object.keys(opts.secrets).length
      ) {
        throw new AlephaError(
          `${key} is a static site: it has no process, so it has no environment for the ${Object.keys(opts.secrets).length} value(s) in its secret set`,
        );
      }
      if (opts.secrets) refuseBayOwned(opts.secrets);

      const instance = AppDeployer.instanceDir(opts.root, name, opts.env);
      const release = AppDeployer.releaseName(
        instance,
        this.dateTime.nowISOString(),
      );
      const releaseDir = join(instance, "releases", release);
      mkdirSync(dirname(releaseDir), { recursive: true, mode: 0o755 });
      renameSync(staging, releaseDir);
      placed = releaseDir;

      // A stack member whose compose file sets `x-lore.replicas` keeps the
      // file's count: the next stack deploy would put it back anyway.
      const replicas =
        opts.replicas === undefined || existing?.stackReplicas
          ? existing?.replicaCount
          : AppStore.checkReplicaCount(opts.replicas);
      let port = 0;
      let provisioned:
        | Awaited<ReturnType<AppDeployer["provision"]>>
        | undefined;
      if (!isStatic(manifest)) {
        port =
          existing?.port ||
          (await AppDeployer.allocatePort(this.store.usedPorts()));
        provisioned = this.provision(opts, name, instance, manifest, port);
        // One process at a time writes the SQLite Bay manages: a stack's
        // own database (its DATABASE_URL) is what lets an app scale.
        if (
          (replicas ?? 1) > 1 &&
          provisioned.databasePath &&
          !(
            existing?.stack &&
            stackBringsDatabase(
              opts.root,
              AppStore.stackProject(existing.stack, opts.env),
            )
          )
        )
          throw new AlephaError(AppStore.sqliteRefusal(key, replicas!));
      } else if ((replicas ?? 1) > 1) {
        throw new AlephaError(
          `${key} is a static site: there is no process to replicate`,
        );
      }
      AppDeployer.swapRelease(instance, release);
      placed = undefined;

      const app: AppRecord = {
        ...existing,
        name,
        env: opts.env,
        domains,
        release,
        port,
        runtime: manifest.runtime,
        runtimeVersion: manifest.runtimeVersion,
        entry: manifest.entry,
        static: isStatic(manifest),
        databasePath: provisioned?.databasePath,
        crons: manifest.crons.length,
        secretSource: provisioned?.secretSource,
        deployedAt: this.dateTime.nowISOString(),
        ...(replicas ? { replicaCount: replicas } : {}),
      };
      if (app.static) delete app.hostPort;
      await this.store.upsert(app);
      return {
        app,
        manifest,
        release,
        previous: existing?.release,
        databasePath: provisioned?.databasePath,
        databaseCreated: Boolean(provisioned?.databaseCreated),
        secretSource: provisioned?.secretSource,
      };
    } finally {
      rmSync(staging, { recursive: true, force: true });
      if (placed) rmSync(placed, { recursive: true, force: true });
    }
  }

  /**
   * Register an image app: its domains, its host port and its `.env`.
   * Nothing is pulled or started here, and there is no release folder: the
   * image is the release, and a rollback is the previous record.
   */
  public async runImage(opts: ImageDeployOptions): Promise<ImageDeployResult> {
    if (!opts.image.includes("@sha256:")) {
      throw new AlephaError(
        `image "${opts.image}" has no digest: an image app deploys by digest (ref@sha256:...), so a rollback can return to exactly what it replaced`,
      );
    }
    if (
      !Number.isInteger(opts.containerPort) ||
      opts.containerPort <= 0 ||
      opts.containerPort > 65535
    ) {
      throw new AlephaError(
        "an image app needs the port it listens on inside the image (--port)",
      );
    }
    if (opts.healthPath && !opts.healthPath.startsWith("/"))
      throw new AlephaError(
        `health path "${opts.healthPath}" must start with /`,
      );
    for (const [what, value] of [
      ["name", opts.name],
      ["env", opts.env],
    ] as const) {
      if (!this.usableName(what, value, opts.env)) {
        throw new AlephaError(
          `the ${what} "${value}" is not one Bay can use: lowercase letters, digits and inner dashes, 63 at most`,
        );
      }
    }
    const key = AppStore.appKey(opts.name, opts.env);
    const existing = this.store.get(key);
    // A stack's app service may move from an archive to an image in place.
    const transitioningArchive = Boolean(
      existing && existing.runtime !== "image",
    );
    if (transitioningArchive && existing!.serviceKind !== "app") {
      throw new AlephaError(
        `${key} runs an archive; remove it before deploying an image under the same name`,
      );
    }
    let domains = opts.domains?.length
      ? opts.domains
      : (existing?.domains ?? []);
    // A stack's app service is routed by its stack: none is fine.
    if (!domains.length && !existing?.stack) {
      if (!opts.baseDomain)
        throw new AlephaError(
          "no domain given and no apps:baseDomain configured",
        );
      domains = [
        `${AppDeployer.subdomain(opts.name, opts.env)}.${opts.baseDomain}`,
      ];
    }
    domains = domains.map((d) => d.toLowerCase());
    for (const host of domains) {
      const owner = this.store.claimedBy(host);
      if (owner && owner !== key)
        throw new AlephaError(`domain ${host} is already served by ${owner}`);
    }
    const clash = this.store
      .list()
      .find(
        (a) =>
          AppStore.appKey(a.name, a.env) !== key &&
          AppDeployer.namesCollide(AppStore.appKey(a.name, a.env), key),
      );
    if (clash)
      throw new AlephaError(
        `${key} would share its container name with ${AppStore.appKey(clash.name, clash.env)}; rename one of them`,
      );
    if (opts.secrets) refuseBayOwned(opts.secrets);

    // A redeploy without --volume keeps the volumes it had.
    const volumes =
      opts.volumes === undefined
        ? existing?.volumes
        : opts.volumes.length
          ? AppDeployer.parseVolumes(opts.volumes, opts.name, opts.env)
          : undefined;

    // A stack member whose compose file sets `x-lore.replicas` keeps the
    // file's count: the next stack deploy would put it back anyway.
    const replicas =
      opts.replicas === undefined || existing?.stackReplicas
        ? existing?.replicaCount
        : AppStore.checkReplicaCount(opts.replicas);

    const instance = AppDeployer.instanceDir(opts.root, opts.name, opts.env);
    mkdirSync(instance, { recursive: true, mode: 0o700 });
    const envPath = join(instance, ".env");
    const envExisted = existsSync(envPath);
    const previousEnv: EnvSnapshot = {
      path: envPath,
      exists: envExisted,
      content: envExisted ? readFileSync(envPath, "utf8") : undefined,
    };
    const env = loadEnvFile(envPath);
    if (transitioningArchive) {
      for (const archiveKey of AppDeployer.ARCHIVE_ONLY_ENV_KEYS)
        delete env[archiveKey];
      if (env.DATABASE_URL?.startsWith("sqlite://")) delete env.DATABASE_URL;
    }
    if (!envExisted || opts.secrets || transitioningArchive)
      writeEnvFile(envPath, { ...env, ...opts.secrets });

    const app: AppRecord = {
      ...existing,
      name: opts.name,
      env: opts.env,
      domains,
      release: opts.image.slice(
        opts.image.indexOf("@sha256:") + 8,
        opts.image.indexOf("@sha256:") + 20,
      ),
      port:
        existing?.port ||
        (await AppDeployer.allocatePort(this.store.usedPorts())),
      runtime: "image",
      static: false,
      image: opts.image,
      images: [
        ...new Set([
          opts.image,
          ...(existing?.runtime === "image" && existing.image
            ? [existing.image]
            : []),
          ...(existing?.images ?? []),
        ]),
      ],
      containerPort: opts.containerPort,
      healthPath: opts.healthPath,
      deployedAt: this.dateTime.nowISOString(),
      ...(replicas ? { replicaCount: replicas } : {}),
    };
    if (volumes?.length) app.volumes = volumes;
    else delete app.volumes;
    // An image app carries none of an archive app's fields.
    delete app.entry;
    delete app.runtimeVersion;
    delete app.databasePath;
    delete app.crons;
    delete app.uid;
    delete app.relaxed;
    delete app.runtimeImage;
    await this.store.upsert(app);
    return { app, previous: existing, previousEnv };
  }

  /**
   * The instance's own folders (outside any release: they belong to the
   * app, not to one build of it) and its `.env`: the secret set merged,
   * APP_SECRET kept, else Lore's, else minted, a SQLite database when the
   * app declares one and brings no DATABASE_URL, and the Bay-owned keys.
   */
  protected provision(
    opts: DeployOptions,
    name: string,
    instance: string,
    m: AppManifest,
    port: number,
  ) {
    const dataDir = join(instance, "data");
    const storageDir = join(instance, "storage");
    const scratchDir = join(instance, "scratch");
    for (const dir of [dataDir, storageDir, scratchDir])
      mkdirSync(dir, { recursive: true, mode: 0o755 });

    const envPath = join(instance, ".env");
    const env = loadEnvFile(envPath);
    Object.assign(env, opts.secrets ?? {});

    let secretSource = AppDeployer.SECRET_KEPT;
    if (!env.APP_SECRET) {
      if (opts.appSecretCandidate) {
        checkAppSecret(opts.appSecretCandidate);
        env.APP_SECRET = opts.appSecretCandidate;
        secretSource = AppDeployer.SECRET_FROM_LORE;
      } else {
        env.APP_SECRET = randomBytes(32).toString("hex");
        secretSource = AppDeployer.SECRET_MINTED;
      }
    }

    let databasePath: string | undefined;
    let databaseCreated = false;
    const userDatabase =
      env.DATABASE_URL && !env.DATABASE_URL.startsWith("sqlite://");
    if (m.resources.database && !userDatabase) {
      databasePath = join(dataDir, "app.db");
      if (!existsSync(databasePath)) {
        writeFileSync(databasePath, "", { mode: 0o600 });
        databaseCreated = true;
      }
      env.DATABASE_URL = `sqlite://${databasePath}`;
    }
    // Bay's, rewritten on every deploy like the other Bay-owned keys: a value
    // the .env already held (a stale path carried from another layout) would
    // point outside the container's mounts.
    if (m.resources.bucket && !env.S3_ENDPOINT) env.STORAGE_PATH = storageDir;
    else delete env.STORAGE_PATH;

    env.APP_NAME = `${name}-${opts.env}`;
    env.DATA_DIR = scratchDir;
    env.SERVER_PORT = String(port);
    env.SERVER_HOST = "127.0.0.1";
    env.NODE_ENV = "production";
    writeEnvFile(envPath, env);
    return { databasePath, databaseCreated, secretSource };
  }

  /**
   * Keep the release being served, the one before it (the rollback
   * target) and the newest others up to KEEP_RELEASES; remove the rest.
   */
  public pruneReleases(
    root: string,
    app: AppRecord,
    previous?: string,
  ): string[] {
    const dir = join(
      AppDeployer.instanceDir(root, app.name, app.env),
      "releases",
    );
    if (!existsSync(dir)) return [];
    const all = readdirSync(dir)
      .filter((r) => statSync(join(dir, r)).isDirectory())
      .sort()
      .toReversed();
    const keep = new Set([app.release, previous].filter(Boolean) as string[]);
    for (const r of all) {
      if (keep.size >= AppDeployer.KEEP_RELEASES) break;
      keep.add(r);
    }
    const pruned = all.filter((r) => !keep.has(r));
    for (const r of pruned)
      rmSync(join(dir, r), { recursive: true, force: true });
    return pruned;
  }
}
