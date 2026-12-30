import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

import { $inject } from "alepha";

import { AppDeployer } from "../apps/AppDeployer.ts";
import { type AppRecord, AppStore } from "../apps/AppStore.ts";
import { HostChangeNotifier } from "../backups/HostChangeNotifier.ts";
import { StateStore } from "../config/StateStore.ts";
import { ControlRefusal } from "../control/ControlServer.ts";
import { AtomicFileWriter } from "../core/AtomicFileWriter.ts";
import { loadEnvFile, writeEnvFile } from "../helpers/appEnv.ts";
import { untar } from "../helpers/untar.ts";
import { ComposeRefusal, LoadedStack } from "./compose.ts";

export interface StackRevision {
  number: number;
  /** The bundle's digest: the same bundle again is this revision again. */
  sha256?: string;
  /** Every image the revision resolved, by service: a rollback pulls exactly what ran. */
  digests: Record<string, string>;
  appliedAt?: string;
}

/**
 * One running copy of a stack, `umami/production`, as `state.json` keeps
 * it: its own Compose project, network, volumes, variables and routes.
 */
export interface StackEnvRecord {
  stack: string;
  env: string;
  /** What route labels resolve against: `@` is this domain. */
  baseDomain?: string;
  /** The revision applied, 0 before the first. */
  revision: number;
  revisions: StackRevision[];
  /** Full-domain routes, set per environment (Lore's, or `bay stacks route`). */
  routes: Array<{ service: string; domain: string }>;
  /** The loopback port each published container port got, `service:port`: kept across deploys. */
  hostPorts: Record<string, number>;
  /** Each public `x-lore.tcp` port and the loopback port it forwards to. */
  tcp: Record<string, number>;
  /** The public TCP ports Bay terminates TLS on. */
  tcpTls: number[];
  /** Each named volume and the services mounting it. */
  volumes: Record<string, string[]>;
  stopped?: boolean;
  /** Each service's last backup. */
  backups?: Record<string, { at: string; key: string; bytes: number }>;
}

export interface StackPlanDiff {
  created: string[];
  changed: string[];
  removed: string[];
  fields: Record<string, string[]>;
}

/** What a stack deploy reports: Lore's `stackDeployOutcomeSchema`. */
export interface StackOutcome {
  stack: string;
  env: string;
  revision: number;
  dryRun?: boolean;
  plan: StackPlanDiff;
  members: Array<{
    service: string;
    kind: "app" | "service";
    domains?: string[];
    port?: number;
  }>;
  pending: string[];
  warnings: string[];
  digests?: Record<string, string>;
}

export interface StackDeployOptions {
  stack: string;
  env: string;
  /** A bundle archive to store as a new revision. */
  bundle?: string;
  /**
   * The bundle's digest, as Lore names it: a bundle Bay already holds as a
   * revision is that revision again, with the image digests it recorded,
   * which is how Lore rolls back.
   */
  bundleSha256?: string;
  /** An earlier revision to roll back to, with the digests it recorded. */
  revision?: number;
  dryRun?: boolean;
}

/**
 * Persistence, filesystem layout, variables, registry logins, routes, bundle
 * storage, and revision history for Compose stack environments.
 */
export class StackStore {
  /** A revision bundle, unpacked: configuration, never data. */
  public static readonly MAX_BUNDLE_BYTES = 16 * 1024 * 1024;
  /** Revisions kept per stack environment, the applied one always among them. */
  public static readonly KEEP_REVISIONS = 10;
  public static readonly MODEL_FILE = ".bay-model.json";
  protected static readonly VAR_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
  protected static readonly HOST =
    /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;

  protected readonly state = $inject(StateStore);
  protected readonly files = $inject(AtomicFileWriter);
  protected readonly apps = $inject(AppStore);
  protected readonly hostChanges = $inject(HostChangeNotifier);
  protected root?: string;

  public static stackKey(stack: string, env: string): string {
    return `${stack}/${env}`;
  }

  public static memberName(stack: string, service: string): string {
    return `${stack}.${service}`;
  }

  public static checkNames(stack: string, env: string): void {
    for (const [what, value] of [
      ["stack", stack],
      ["env", env],
    ] as const)
      if (!AppDeployer.NAME_PATTERN.test(value))
        throw new ControlRefusal(
          `the ${what} "${value}" is not one Bay can use: lowercase letters, digits and inner dashes, 63 at most`,
        );
  }

  public static sortKeys(v: unknown): unknown {
    return Array.isArray(v)
      ? v.map((item) => StackStore.sortKeys(item))
      : v && typeof v === "object"
        ? Object.fromEntries(
            Object.keys(v as object)
              .sort()
              .map((k) => [
                k,
                StackStore.sortKeys((v as Record<string, unknown>)[k]),
              ]),
          )
        : v;
  }

  public use(root: string): void {
    this.root = root;
  }

  public get currentRoot(): string | undefined {
    return this.root;
  }

  public get rootDir(): string {
    if (!this.root)
      throw new ControlRefusal(
        { status: 409 },
        { message: "apps is off on this Bay (bay set apps true, on Linux)" },
      );
    return this.root;
  }

  // ------------------------------------------------------------------ paths

  public dir(stack: string, env: string): string {
    return join(this.rootDir, "stacks", AppStore.stackProject(stack, env));
  }

  public revisionDir(stack: string, env: string, n: number): string {
    return join(this.dir(stack, env), "revisions", String(n));
  }

  protected varsFile(stack: string, env: string): string {
    return join(this.dir(stack, env), ".env");
  }

  protected registriesFile(stack: string, env: string): string {
    return join(this.dir(stack, env), "registries.json");
  }

  /**
   * `a-b` in `c` and `a` in `b-c` are both the Compose project `a-b-c`:
   * one folder, one set of volumes. The first to use it owns it, written
   * in the folder, and the other is refused rather than handed its data.
   */
  public claimDir(stack: string, env: string): void {
    const dir = this.dir(stack, env);
    const owner = join(dir, ".owner");
    const key = StackStore.stackKey(stack, env);
    const claimed = existsSync(owner)
      ? readFileSync(owner, "utf8").trim()
      : this.list().find(
          (r) =>
            AppStore.stackProject(r.stack, r.env) ===
              AppStore.stackProject(stack, env) &&
            StackStore.stackKey(r.stack, r.env) !== key,
        ) && "another";
    if (claimed && claimed !== key)
      throw new ControlRefusal(
        `${key} would share the Compose project ${AppStore.stackProject(stack, env)} with ${claimed === "another" ? "another stack environment" : claimed}: rename the stack or the environment`,
      );
    if (!claimed) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(owner, `${key}\n`);
    }
  }

  // ------------------------------------------------------------------ state

  public list(): StackEnvRecord[] {
    return Object.values(this.state.current.stacks).sort((a, b) =>
      StackStore.stackKey(a.stack, a.env).localeCompare(
        StackStore.stackKey(b.stack, b.env),
      ),
    );
  }

  public get(stack: string, env: string): StackEnvRecord | undefined {
    return this.state.current.stacks[StackStore.stackKey(stack, env)];
  }

  public require(stack: string, env: string): StackEnvRecord {
    const record = this.get(stack, env);
    if (!record)
      throw new ControlRefusal(
        { status: 404 },
        { message: `no stack ${StackStore.stackKey(stack, env)} on this Bay` },
      );
    return record;
  }

  public async mutate(
    stack: string,
    env: string,
    change: (record: StackEnvRecord) => void,
  ): Promise<StackEnvRecord> {
    let out!: StackEnvRecord;
    await this.state.update((state) => {
      const all = state.stacks;
      const record = (all[StackStore.stackKey(stack, env)] ??= {
        stack,
        env,
        revision: 0,
        revisions: [],
        routes: [],
        hostPorts: {},
        tcp: {},
        tcpTls: [],
        volumes: {},
      });
      change(record);
      out = record;
    });
    return out;
  }

  public async removeRecord(stack: string, env: string): Promise<void> {
    await this.state.update((state) => {
      delete state.stacks[StackStore.stackKey(stack, env)];
    });
  }

  /** The app records of a stack environment's services. */
  public members(stack: string, env: string): AppRecord[] {
    return this.apps
      .list()
      .filter((a) => a.stack === stack && a.env === env && a.service);
  }

  /** Every host port an app or a stack holds. */
  public claimedPorts(): Set<number> {
    const used = this.apps.usedPorts();
    for (const e of this.list())
      for (const p of Object.values(e.hostPorts)) used.add(p);
    return used;
  }

  // ------------------------------------------------------------- variables

  public vars(stack: string, env: string): Record<string, string> {
    return loadEnvFile(this.varsFile(stack, env));
  }

  /** Merge variables; answer the keys whose value changed. Written 0600: they are passwords. */
  public setVars(
    stack: string,
    env: string,
    updates: Record<string, string>,
  ): string[] {
    StackStore.checkNames(stack, env);
    this.claimDir(stack, env);
    for (const key of Object.keys(updates))
      if (!StackStore.VAR_NAME.test(key))
        throw new ControlRefusal(
          `"${key}" is not a variable name: letters, digits and underscores, not starting with a digit`,
        );
    const current = this.vars(stack, env);
    const changed = Object.keys(updates)
      .filter((k) => current[k] !== updates[k])
      .sort();
    if (!changed.length) return [];
    for (const k of changed) current[k] = updates[k]!;
    mkdirSync(this.dir(stack, env), { recursive: true, mode: 0o700 });
    writeEnvFile(this.varsFile(stack, env), current);
    this.hostChanges.notify(`stack-vars:${StackStore.stackKey(stack, env)}`);
    return changed;
  }

  public unsetVars(stack: string, env: string, keys: string[]): string[] {
    const current = this.vars(stack, env);
    const removed = keys.filter((k) => k in current).sort();
    if (!removed.length) return [];
    for (const k of removed) delete current[k];
    writeEnvFile(this.varsFile(stack, env), current);
    this.hostChanges.notify(`stack-vars:${StackStore.stackKey(stack, env)}`);
    return removed;
  }

  // ------------------------------------------------------------ registries

  /** Replace the registry logins a stack pulls with: Lore's, on every deploy. */
  public setRegistries(
    stack: string,
    env: string,
    credentials: Array<{ host: string; username: string; password: string }>,
  ): void {
    this.files.writeJsonSync(this.registriesFile(stack, env), credentials, {
      mode: 0o600,
    });
    this.hostChanges.notify(
      `stack-registries:${StackStore.stackKey(stack, env)}`,
    );
  }

  /** The `X-Registry-Auth` for an image, from the stack's logins. */
  public registryAuth(
    stack: string,
    env: string,
    image: string,
  ): string | undefined {
    const file = this.registriesFile(stack, env);
    if (!existsSync(file)) return undefined;
    const first = image.split("/")[0]!;
    const host =
      image.includes("/") &&
      (first.includes(".") || first.includes(":") || first === "localhost")
        ? first
        : "docker.io";
    const list = JSON.parse(readFileSync(file, "utf8")) as Array<{
      host: string;
      username: string;
      password: string;
    }>;
    const login = list.find((c) => c.host === host);
    if (!login) return undefined;
    // Docker wants the padding Node's own "base64url" leaves out, and pulls
    // with no login at all when it is missing (#Q6628).
    return Buffer.from(
      JSON.stringify({
        username: login.username,
        password: login.password,
        serveraddress: host,
      }),
    )
      .toString("base64")
      .replaceAll("+", "-")
      .replaceAll("/", "_");
  }

  // ---------------------------------------------------------------- routes

  public async setRoutes(
    stack: string,
    env: string,
    routes: Array<{ service: string; domain: string }> | undefined,
    baseDomain?: string,
  ): Promise<void> {
    StackStore.checkNames(stack, env);
    for (const r of routes ?? []) {
      const domain = r.domain.trim().toLowerCase();
      if (!StackStore.HOST.test(domain))
        throw new ControlRefusal(`route ${r.domain} is not a bare host name`);
      r.domain = domain;
    }
    if (baseDomain && !StackStore.HOST.test(baseDomain.toLowerCase()))
      throw new ControlRefusal(
        `base domain ${baseDomain} is not a bare host name`,
      );
    await this.mutate(stack, env, (record) => {
      if (routes) record.routes = routes;
      if (baseDomain) record.baseDomain = baseDomain.toLowerCase();
    });
  }

  // -------------------------------------------------------- bundles & diff

  /** Store a bundle as revision `n`: unpacked beside, then renamed into place. */
  public async storeBundle(
    archive: string,
    stack: string,
    env: string,
    n: number,
  ): Promise<string> {
    const final = this.revisionDir(stack, env, n);
    mkdirSync(dirname(final), { recursive: true, mode: 0o700 });
    const tmp = mkdtempSync(join(dirname(final), ".incoming-"));
    try {
      try {
        await untar(
          archive,
          tmp,
          StackStore.MAX_BUNDLE_BYTES,
          StackStore.MAX_BUNDLE_BYTES,
        );
      } catch (error) {
        const message = (error as Error).message;
        if (message.includes("limit")) {
          throw new ComposeRefusal(
            `bundle is over ${StackStore.MAX_BUNDLE_BYTES >> 20} MiB unpacked: configuration belongs in a bundle, data in a volume or an image`,
          );
        }
        throw error;
      }
      LoadedStack.composeFile(tmp);
      rmSync(final, { recursive: true, force: true });
      renameSync(tmp, final);
      return final;
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }

  public writeModelSnapshot(
    revisionDir: string,
    snapshot: Record<string, unknown>,
  ): void {
    this.files.writeJsonSync(
      join(revisionDir, StackStore.MODEL_FILE),
      snapshot,
      {
        mode: 0o600,
      },
    );
  }

  public diff(
    stack: string,
    env: string,
    before: StackEnvRecord,
    after: Record<string, unknown>,
  ): StackPlanDiff {
    const plan: StackPlanDiff = {
      created: [],
      changed: [],
      removed: [],
      fields: {},
    };
    let previous: Record<string, unknown> = {};
    if (before.revision) {
      const file = join(
        this.revisionDir(stack, env, before.revision),
        StackStore.MODEL_FILE,
      );
      if (existsSync(file)) previous = JSON.parse(readFileSync(file, "utf8"));
    }
    const same = (a: unknown, b: unknown) =>
      JSON.stringify(StackStore.sortKeys(a)) ===
      JSON.stringify(StackStore.sortKeys(b));
    for (const [name, def] of Object.entries(after)) {
      if (!(name in previous)) plan.created.push(name);
      else if (!same(previous[name], def)) {
        plan.changed.push(name);
        const a = (previous[name] ?? {}) as Record<string, unknown>;
        const b = (def ?? {}) as Record<string, unknown>;
        plan.fields[name] = [...new Set([...Object.keys(a), ...Object.keys(b)])]
          .filter((k) => !same(a[k], b[k]))
          .sort();
      }
    }
    for (const name of Object.keys(previous))
      if (!(name in after)) plan.removed.push(name);
    plan.created.sort();
    plan.changed.sort();
    plan.removed.sort();
    return plan;
  }

  /**
   * Keep the last revisions and the applied one; drop the rest from disk and
   * state, and answer the images they named.
   */
  public async prune(stack: string, env: string): Promise<string[]> {
    const record = this.get(stack, env);
    if (!record) return [];
    const keep = new Set(
      record.revisions
        .map((r) => r.number)
        .sort((a, b) => b - a)
        .slice(0, StackStore.KEEP_REVISIONS),
    );
    keep.add(record.revision);
    const drop = record.revisions.filter((r) => !keep.has(r.number));
    if (!drop.length) return [];
    for (const r of drop)
      rmSync(this.revisionDir(stack, env, r.number), {
        recursive: true,
        force: true,
      });
    await this.mutate(stack, env, (rec) => {
      rec.revisions = rec.revisions.filter((r) => keep.has(r.number));
    });
    return drop.flatMap((r) => Object.values(r.digests));
  }
}
