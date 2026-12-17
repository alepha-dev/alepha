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

import { AlephaError, $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";

import { allocatePort, NAME_PATTERN } from "../apps/AppDeployer.ts";
import { loadEnvFile, writeEnvFile } from "../apps/appEnv.ts";
import {
  type AppRecord,
  AppStore,
  appKey,
  replicaCountOf,
  sqliteRefusal,
  stackProject,
} from "../apps/AppStore.ts";
import { AppSupervisor } from "../apps/AppSupervisor.ts";
import { containerName } from "../apps/DockerClient.ts";
import { untar } from "../apps/untar.ts";
import { HostChangeNotifier } from "../backups/HostChangeNotifier.ts";
import { ConfigStore } from "../config/ConfigStore.ts";
import { StateStore } from "../config/StateStore.ts";
import { ControlRefusal } from "../control/ControlServer.ts";
import { AtomicFileWriter } from "../core/AtomicFileWriter.ts";
import { InFlight } from "../daemon/InFlight.ts";
import { Ledger } from "../daemon/Ledger.ts";
import { caddyCertFor, caddyDirs } from "../ingress/caddy.ts";
import {
  ComposeRefusal,
  composeFile,
  LoadedStack,
  type PublishedPort,
  type StackPlan,
} from "./compose.ts";
import { ComposeRunner } from "./ComposeRunner.ts";
import { type TcpForward, TcpForwarder } from "./TcpForwarder.ts";
import { resolveRoute, type XLore } from "./xlore.ts";

/** A revision bundle, unpacked: configuration, never data. */
export const MAX_BUNDLE_BYTES = 16 * 1024 * 1024;
/** Revisions kept per stack environment, the applied one always among them. */
export const KEEP_REVISIONS = 10;
const UP_TIMEOUT_SECONDS = 300;
const MODEL_FILE = ".bay-model.json";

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

export const stackKey = (stack: string, env: string) => `${stack}/${env}`;
export const memberName = (stack: string, service: string) =>
  `${stack}.${service}`;

const VAR_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const HOST =
  /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;

/**
 * Compose stacks: groups of apps and services described by one compose
 * file, each environment its own Compose project.
 *
 * The user's file is applied as written, with Bay's override on top
 * (container names, pinned images, loopback ports, app services parked):
 * `docker compose up --wait` starts the services in dependency order and
 * waits for their healthchecks before any app service starts, so an app's
 * migrations never race its database. App services are Bay's own apps, run
 * blue/green on the stack's network under their service name. Every service
 * is recorded as an app member (`<stack>.<service>`), so the proxy, the
 * status and Lore see it like any app.
 */
export class Stacks {
  protected readonly log = $logger();
  protected readonly config = $inject(ConfigStore);
  protected readonly state = $inject(StateStore);
  protected readonly files = $inject(AtomicFileWriter);
  protected readonly store = $inject(AppStore);
  protected readonly supervisor = $inject(AppSupervisor);
  protected readonly ledger = $inject(Ledger);
  protected readonly hostChanges = $inject(HostChangeNotifier);
  protected readonly composeRunner = $inject(ComposeRunner);
  protected readonly dateTime = $inject(DateTimeProvider);
  public readonly tcp = new TcpForwarder();
  protected readonly locks = new Map<string, Promise<unknown>>();
  public readonly inFlight = new InFlight();
  protected root?: string;

  /** Point at the apps root: the daemon's start, or a spec. */
  public use(root: string): void {
    this.root = root;
  }

  public get rootDir(): string {
    return this.dataRoot;
  }

  protected get dataRoot(): string {
    if (!this.root)
      throw new ControlRefusal(
        { status: 409 },
        { message: "apps is off on this Bay (bay set apps true, on Linux)" },
      );
    return this.root;
  }

  // ------------------------------------------------------------------ paths

  public dir(stack: string, env: string): string {
    return join(this.dataRoot, "stacks", stackProject(stack, env));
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
  protected claimDir(stack: string, env: string): void {
    const dir = this.dir(stack, env);
    const owner = join(dir, ".owner");
    const key = stackKey(stack, env);
    const claimed = existsSync(owner)
      ? readFileSync(owner, "utf8").trim()
      : this.list().find(
          (r) =>
            stackProject(r.stack, r.env) === stackProject(stack, env) &&
            stackKey(r.stack, r.env) !== key,
        ) && "another";
    if (claimed && claimed !== key)
      throw new ControlRefusal(
        `${key} would share the Compose project ${stackProject(stack, env)} with ${claimed === "another" ? "another stack environment" : claimed}: rename the stack or the environment`,
      );
    if (!claimed) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(owner, `${key}\n`);
    }
  }

  // ------------------------------------------------------------------ state

  public list(): StackEnvRecord[] {
    return Object.values(
      (this.state.current.stacks ?? {}) as unknown as Record<
        string,
        StackEnvRecord
      >,
    ).sort((a, b) =>
      stackKey(a.stack, a.env).localeCompare(stackKey(b.stack, b.env)),
    );
  }

  public get(stack: string, env: string): StackEnvRecord | undefined {
    return (
      this.state.current.stacks as unknown as Record<string, StackEnvRecord>
    )[stackKey(stack, env)];
  }

  protected require(stack: string, env: string): StackEnvRecord {
    const record = this.get(stack, env);
    if (!record)
      throw new ControlRefusal(
        { status: 404 },
        { message: `no stack ${stackKey(stack, env)} on this Bay` },
      );
    return record;
  }

  protected async mutate(
    stack: string,
    env: string,
    change: (record: StackEnvRecord) => void,
  ): Promise<StackEnvRecord> {
    let out!: StackEnvRecord;
    await this.state.update((state) => {
      const all = state.stacks as unknown as Record<string, StackEnvRecord>;
      const record = (all[stackKey(stack, env)] ??= {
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

  /** The app records of a stack environment's services. */
  public members(stack: string, env: string): AppRecord[] {
    return this.store
      .list()
      .filter((a) => a.stack === stack && a.env === env && a.service);
  }

  public static checkNames(stack: string, env: string): void {
    for (const [what, value] of [
      ["stack", stack],
      ["env", env],
    ] as const)
      if (!NAME_PATTERN.test(value))
        throw new ControlRefusal(
          `the ${what} "${value}" is not one Bay can use: lowercase letters, digits and inner dashes, 63 at most`,
        );
  }

  /**
   * Wait for every stack operation in flight (#Q5258), at most `millis`:
   * the stacks part's stop, so their state writes are queued before the
   * store closes. Answers whether they all settled.
   */
  public drain(millis?: number): Promise<boolean> {
    return this.inFlight.drain(millis);
  }

  /**
   * The stacks part is stopping, or started again: while closed, a new
   * command or call is refused ({@link refuseIfStopping}). An operation
   * already in flight, or one an app operation in flight runs, goes on.
   */
  public close(): void {
    this.inFlight.close();
  }

  public open(): void {
    this.inFlight.open();
  }

  public refuseIfStopping(): void {
    this.inFlight.refuseIfClosed();
  }

  /** One deploy of a stack environment at a time. */
  protected async serial<T>(
    stack: string,
    env: string,
    run: () => Promise<T>,
  ): Promise<T> {
    const key = stackKey(stack, env);
    const before = this.locks.get(key) ?? Promise.resolve();
    const next = this.inFlight.track(before.catch(() => {}).then(run));
    this.locks.set(key, next);
    try {
      return await next;
    } finally {
      if (this.locks.get(key) === next) this.locks.delete(key);
    }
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
    Stacks.checkNames(stack, env);
    this.claimDir(stack, env);
    for (const key of Object.keys(updates))
      if (!VAR_NAME.test(key))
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
    this.hostChanges.notify(`stack-vars:${stackKey(stack, env)}`);
    return changed;
  }

  public unsetVars(stack: string, env: string, keys: string[]): string[] {
    const current = this.vars(stack, env);
    const removed = keys.filter((k) => k in current).sort();
    if (!removed.length) return [];
    for (const k of removed) delete current[k];
    writeEnvFile(this.varsFile(stack, env), current);
    this.hostChanges.notify(`stack-vars:${stackKey(stack, env)}`);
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
    this.hostChanges.notify(`stack-registries:${stackKey(stack, env)}`);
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
    return Buffer.from(
      JSON.stringify({
        username: login.username,
        password: login.password,
        serveraddress: host,
      }),
    ).toString("base64url");
  }

  // ---------------------------------------------------------------- routes

  public async setRoutes(
    stack: string,
    env: string,
    routes: Array<{ service: string; domain: string }> | undefined,
    baseDomain?: string,
  ): Promise<void> {
    Stacks.checkNames(stack, env);
    for (const r of routes ?? []) {
      const domain = r.domain.trim().toLowerCase();
      if (!HOST.test(domain))
        throw new ControlRefusal(`route ${r.domain} is not a bare host name`);
      r.domain = domain;
    }
    if (baseDomain && !HOST.test(baseDomain.toLowerCase()))
      throw new ControlRefusal(
        `base domain ${baseDomain} is not a bare host name`,
      );
    await this.mutate(stack, env, (record) => {
      if (routes) record.routes = routes;
      if (baseDomain) record.baseDomain = baseDomain.toLowerCase();
    });
  }

  // ---------------------------------------------------------------- deploy

  /** Store a bundle as revision `n`: unpacked beside, then renamed into place. */
  protected async storeBundle(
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
        await untar(archive, tmp, MAX_BUNDLE_BYTES, MAX_BUNDLE_BYTES);
      } catch (error) {
        const message = (error as Error).message;
        if (message.includes("limit")) {
          throw new ComposeRefusal(
            `bundle is over ${MAX_BUNDLE_BYTES >> 20} MiB unpacked: configuration belongs in a bundle, data in a volume or an image`,
          );
        }
        throw error;
      }
      composeFile(tmp);
      rmSync(final, { recursive: true, force: true });
      renameSync(tmp, final);
      return final;
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }

  /** Every host port an app or a stack holds. */
  protected claimedPorts(): Set<number> {
    const used = this.store.usedPorts();
    for (const e of this.list())
      for (const p of Object.values(e.hostPorts)) used.add(p);
    return used;
  }

  public deploy(opts: StackDeployOptions): Promise<StackOutcome> {
    Stacks.checkNames(opts.stack, opts.env);
    // An upgrade waits for it, queued behind another deploy included (#Q5301).
    return this.ledger.run(
      `stack deploy ${stackKey(opts.stack, opts.env)}`,
      () => this.serial(opts.stack, opts.env, () => this.deployNow(opts)),
    );
  }

  protected async deployNow(opts: StackDeployOptions): Promise<StackOutcome> {
    const { stack, env } = opts;
    this.claimDir(stack, env);
    const before = structuredClone(this.get(stack, env)) ?? {
      stack,
      env,
      revision: 0,
      revisions: [],
      routes: [],
      hostPorts: {},
      tcp: {},
      tcpTls: [],
      volumes: {},
    };

    // Which revision: a new one from a bundle, an earlier one for a
    // rollback, or the current one again.
    let n: number;
    let recorded: Record<string, string> | undefined;
    let dir: string;
    let cleanup = () => {};
    const known = opts.bundleSha256
      ? before.revisions.find(
          (r) =>
            r.sha256 === opts.bundleSha256 &&
            existsSync(this.revisionDir(stack, env, r.number)),
        )
      : undefined;
    if (known) opts = { ...opts, bundle: undefined, revision: known.number };
    if (opts.bundle) {
      n = Math.max(0, ...before.revisions.map((r) => r.number)) + 1;
      if (opts.dryRun) {
        dir = await this.storeBundle(opts.bundle, stack, env, -1);
        const dry = join(dirname(dir), ".dry-run");
        rmSync(dry, { recursive: true, force: true });
        renameSync(dir, dry);
        dir = dry;
        cleanup = () => rmSync(dry, { recursive: true, force: true });
      } else dir = await this.storeBundle(opts.bundle, stack, env, n);
    } else {
      const wanted = opts.revision ?? before.revision;
      if (!wanted)
        throw new ControlRefusal(
          `${stackKey(stack, env)} has no revision yet: deploy a bundle first`,
        );
      const rev = before.revisions.find((r) => r.number === wanted);
      if (!rev)
        throw new ControlRefusal(
          `${stackKey(stack, env)} has no revision ${wanted}`,
        );
      n = rev.number;
      recorded = rev.digests;
      dir = this.revisionDir(stack, env, n);
    }

    try {
      const project = stackProject(stack, env);
      const loaded = await LoadedStack.load(
        dir,
        project,
        this.vars(stack, env),
        this.composeRunner,
      );
      loaded.validate();
      const lore = loaded.lore();

      const base =
        before.baseDomain ||
        (this.config.current.apps.baseDomain
          ? `${env === "production" ? stack : `${stack}-${env}`}.${this.config.current.apps.baseDomain}`
          : undefined);
      const domains = this.domainsOf(stack, env, before, lore, base);
      const targets = this.routeTargets(loaded, lore, domains);
      this.checkReplicas(stack, env, lore);

      const hostPorts = { ...before.hostPorts };
      const used = this.claimedPorts();
      const published = await loaded.rewritePorts(async (service, target) => {
        const key = `${service}:${target}`;
        if (hostPorts[key]) return hostPorts[key]!;
        const port = await allocatePort(used);
        used.add(port);
        hostPorts[key] = port;
        return port;
      });

      // Snapshotted before images are pinned: a plan compares what the
      // files say, so an unchanged tag is unchanged even when it now
      // resolves anew.
      const snapshot = loaded.comparable(lore);
      const plan = this.diff(stack, env, before, snapshot);
      const tcp = this.tcpOf(stack, env, lore, hostPorts);
      const outcome: StackOutcome = {
        stack,
        env,
        revision: n,
        ...(opts.dryRun ? { dryRun: true } : {}),
        plan,
        members: [],
        pending: [],
        warnings: loaded.healthWarnings(lore),
      };
      if (opts.dryRun) {
        outcome.members = loaded.services.map((service) => ({
          service,
          kind: lore[service]!.app ? "app" : "service",
          ...(domains[service]?.length ? { domains: domains[service] } : {}),
        }));
        return outcome;
      }

      const pinned = await this.pin(stack, env, loaded, recorded);
      try {
        await this.up(stack, env, loaded, lore, pinned, published);
      } catch (error) {
        throw new AlephaError(
          await this.restore(before, n, loaded, error as Error),
        );
      }

      // Members, recorded once the services are healthy. Those the
      // revision drops go first, so a domain moving to another service is
      // never served by two.
      const current = new Set(loaded.services);
      for (const old of this.members(stack, env)) {
        if (current.has(old.service!)) continue;
        if (old.serviceKind === "app")
          await this.supervisor.remove(old).catch(() => {});
        await this.store.remove(appKey(old.name, old.env));
      }
      for (const service of loaded.services) {
        const x = lore[service]!;
        const member = {
          service,
          kind: (x.app ? "app" : "service") as "app" | "service",
          ...(domains[service]?.length ? { domains: domains[service] } : {}),
        };
        if (!x.app) {
          const target = targets[service];
          const port = target ? hostPorts[`${service}:${target}`] : undefined;
          const name = memberName(stack, service);
          const existing = this.store.get(appKey(name, env));
          const declared = x.backup?.policy as
            | Record<string, unknown>
            | undefined;
          const backup =
            existing?.backup || declared
              ? {
                  ...existing?.backup,
                  ...(declared ? { declared } : { declared: undefined }),
                }
              : undefined;
          await this.store.upsert({
            name,
            env,
            domains: domains[service] ?? [],
            release: `revision ${n}`,
            port: target ?? 0,
            ...(port ? { hostPort: port } : {}),
            runtime: "image",
            image: pinned[service],
            static: false,
            stack,
            service,
            serviceKind: "service",
            ...(x.backup
              ? { stackBackup: x.backup as Record<string, unknown> }
              : {}),
            ...(backup ? { backup } : {}),
          });
          outcome.members.push({ ...member, ...(port ? { port } : {}) });
        } else {
          await this.recordAppMember(
            stack,
            env,
            service,
            x,
            domains[service] ?? [],
            outcome,
          );
          outcome.members.push(member);
        }
      }
      outcome.digests = pinned;
      const appliedAt = this.dateTime.nowISOString();
      await this.mutate(stack, env, (record) => {
        record.revision = n;
        record.hostPorts = hostPorts;
        record.tcp = Object.fromEntries(
          Object.entries(tcp).map(([k, v]) => [String(k), v]),
        );
        record.tcpTls = Object.values(lore)
          .filter((x) => x.tcp && x.tls)
          .map((x) => x.tcp!);
        record.volumes = loaded.volumeMounts();
        record.stopped = false;
        if (!record.baseDomain && base) record.baseDomain = base;
        const rev = record.revisions.find((r) => r.number === n);
        if (rev) rev.appliedAt = appliedAt;
        else
          record.revisions.push({
            number: n,
            digests: pinned,
            appliedAt,
            ...(opts.bundleSha256 ? { sha256: opts.bundleSha256 } : {}),
          });
      });
      this.files.writeJsonSync(join(dir, MODEL_FILE), snapshot, {
        mode: 0o600,
      });
      await this.syncTcp();
      await this.prune(stack, env);
      this.hostChanges.notify(`stack-deploy:${stackKey(stack, env)}`);
      return outcome;
    } finally {
      cleanup();
    }
  }

  /**
   * Every service's domains: the labels its `x-lore` names under the base
   * domain, and the environment's full-domain routes. A domain another
   * instance serves is refused before anything moves; one this
   * environment's members hold is not, since the deploy moves it.
   */
  protected domainsOf(
    stack: string,
    env: string,
    record: StackEnvRecord,
    lore: Record<string, XLore>,
    base: string | undefined,
  ): Record<string, string[]> {
    const out: Record<string, string[]> = {};
    for (const [service, x] of Object.entries(lore))
      for (const label of x.routes) {
        if (!base)
          throw new ControlRefusal(
            `service ${service} routes "${label}", but ${stackKey(stack, env)} has no base domain: bay set apps:baseDomain, or give the environment one`,
          );
        (out[service] ??= []).push(resolveRoute(label, base));
      }
    for (const r of record.routes) {
      if (!lore[r.service])
        throw new ControlRefusal(
          `route ${r.domain} names service ${r.service}, which the compose file does not have`,
        );
      (out[r.service] ??= []).push(r.domain);
    }
    const servedBy = new Map<string, string>();
    for (const service of Object.keys(out).sort()) {
      for (const domain of out[service]!.sort()) {
        const owner = this.store.claimedBy(domain);
        const ours = this.members(stack, env).some(
          (m) => appKey(m.name, m.env) === owner,
        );
        if (owner && !ours)
          throw new ControlRefusal(
            `service ${service}: domain ${domain} is already served by ${owner}`,
          );
        const other = servedBy.get(domain);
        if (other && other !== service)
          throw new ControlRefusal(
            `domain ${domain} is routed to both ${other} and ${service}: keep one`,
          );
        servedBy.set(domain, service);
      }
    }
    return out;
  }

  /** The container port each routed service is reached on, published on loopback. */
  protected routeTargets(
    loaded: LoadedStack,
    lore: Record<string, XLore>,
    domains: Record<string, string[]>,
  ): Record<string, number> {
    const out: Record<string, number> = {};
    for (const name of loaded.services) {
      const x = lore[name]!;
      if (x.app) continue;
      if (domains[name]?.length) {
        const target = x.port || loaded.firstPort(name);
        if (!target)
          throw new ControlRefusal(
            `service ${name} is routed but publishes no port: add ports, or x-lore.port`,
          );
        loaded.publish(name, target);
        out[name] = target;
      }
      if (x.tcp) loaded.publish(name, x.tcp);
    }
    return out;
  }

  /**
   * Each `x-lore.tcp` port and its loopback target. A public port is one
   * per host; a tunnel carries HTTP only, and TLS needs Caddy's
   * certificates.
   */
  protected tcpOf(
    stack: string,
    env: string,
    lore: Record<string, XLore>,
    hostPorts: Record<string, number>,
  ): Record<number, number> {
    const out: Record<number, number> = {};
    const mode = this.config.current.apps.ingress.mode;
    for (const [service, x] of Object.entries(lore)) {
      if (!x.tcp) continue;
      if (mode === "cloudflare")
        throw new ControlRefusal(
          `service ${service}: x-lore.${x.tls ? "tls" : "tcp"} opens public port ${x.tcp}, and this machine's cloudflare ingress opens none: it serves HTTP through its tunnel only`,
        );
      if (x.tls && mode !== "caddy")
        throw new ControlRefusal(
          `service ${service}: x-lore.tls needs the caddy ingress, whose certificates it serves (bay set apps:ingress:mode caddy)`,
        );
      for (const e of this.list()) {
        if (e.stack === stack && e.env === env) continue;
        if (String(x.tcp) in e.tcp)
          throw new ControlRefusal(
            `service ${service}: TCP port ${x.tcp} is already opened for ${stackKey(e.stack, e.env)}`,
          );
      }
      out[x.tcp] = hostPorts[`${service}:${x.tcp}`]!;
    }
    return out;
  }

  /** Pin every image (or apply the recorded digests), then make sure the host holds each. */
  protected async pin(
    stack: string,
    env: string,
    loaded: LoadedStack,
    recorded?: Record<string, string>,
  ): Promise<Record<string, string>> {
    const docker = this.supervisor.docker;
    const local = async (image: string) => {
      const info = await docker
        .json("GET", `/images/${image}/json`)
        .catch(() => undefined);
      if (!info)
        throw new AlephaError(
          `image ${image} is not on this host, and pull_policy is never`,
        );
      return image;
    };
    let pinned: Record<string, string>;
    if (recorded) {
      loaded.setImages(recorded);
      pinned = { ...recorded };
    } else
      pinned = await loaded.pinImages(
        (image) =>
          docker.resolveDigest(image, this.registryAuth(stack, env, image)),
        local,
      );
    for (const service of Object.keys(pinned).sort()) {
      const ref = pinned[service]!;
      const svc = loaded.serviceDefs[service] ?? {};
      try {
        if (svc.pull_policy === "never" || ref.startsWith("sha256:"))
          await local(ref);
        else await docker.ensureImage(ref, this.registryAuth(stack, env, ref));
      } catch (error) {
        throw new AlephaError(
          `service ${service}: ${(error as Error).message}`,
        );
      }
    }
    return pinned;
  }

  protected async up(
    stack: string,
    env: string,
    loaded: LoadedStack,
    lore: Record<string, XLore>,
    images: Record<string, string>,
    ports: Record<string, PublishedPort[]>,
  ): Promise<void> {
    const plan: StackPlan = { containerNames: {}, images, ports, apps: [] };
    for (const service of loaded.services) {
      if (lore[service]!.app) plan.apps.push(service);
      else
        plan.containerNames[service] = containerName(
          appKey(memberName(stack, service), env),
        );
    }
    // The network the app services join, created even when Compose runs nothing.
    const network = `${stackProject(stack, env)}_default`;
    const exists = await this.supervisor.docker
      .json("GET", `/networks/${network}`)
      .catch(() => undefined);
    if (!exists)
      await this.supervisor.docker.request("POST", "/networks/create", {
        body: {
          Name: network,
          Driver: "bridge",
          Labels: {
            "com.docker.compose.project": stackProject(stack, env),
            "com.docker.compose.network": "default",
          },
        },
      });
    await loaded.up(plan, UP_TIMEOUT_SECONDS);
  }

  /**
   * After a failed `up`, run again what ran before: Compose recreates the
   * changed services before it starts any, so a failure halfway leaves some
   * stopped. Members and the revision are written only after a successful
   * up, so nothing recorded moved. Answers the deploy's error.
   */
  protected async restore(
    before: StackEnvRecord,
    failed: number,
    applied: LoadedStack,
    cause: Error,
  ): Promise<string> {
    const head = `revision ${failed}: ${cause.message}`;
    if (!before.revision || before.stopped) return head;
    try {
      if (before.revision === failed) {
        await applied.startApplied();
        return `${head}\nits services are started again`;
      }
      const digests = before.revisions.find(
        (r) => r.number === before.revision,
      )?.digests;
      const loaded = await LoadedStack.load(
        this.revisionDir(before.stack, before.env, before.revision),
        applied.project,
        applied.vars,
        this.composeRunner,
      );
      const lore = loaded.lore();
      // What Bay published for routes and TCP, not only the file's own ports.
      for (const key of Object.keys(before.hostPorts)) {
        const [service, target] = key.split(":");
        if (service && target) loaded.publish(service, Number(target));
      }
      const published = await loaded.rewritePorts(async (service, target) => {
        const port = before.hostPorts[`${service}:${target}`];
        if (!port)
          throw new AlephaError(
            `service ${service}: no host port was recorded for ${target}`,
          );
        return port;
      });
      const pinned = await this.pin(before.stack, before.env, loaded, digests);
      await this.up(before.stack, before.env, loaded, lore, pinned, published);
      this.log.info("Restored a stack after a failed deploy", {
        stack: stackKey(before.stack, before.env),
        revision: before.revision,
      });
      return `${head}\nrevision ${before.revision}, which the environment ran before, is running again`;
    } catch (error) {
      this.log.error("Restoring a stack after a failed deploy failed", {
        error,
      });
      return `${head}\nrestoring revision ${before.revision} failed too: ${(error as Error).message}`;
    }
  }

  /**
   * `x-lore.replicas` above 1 on an app service whose SQLite Bay manages is
   * refused before anything moves: the stack must bring its own database
   * (a DATABASE_URL in its variables that is not SQLite). A service not
   * deployed yet is checked at its first deploy.
   */
  protected checkReplicas(
    stack: string,
    env: string,
    lore: Record<string, XLore>,
  ): void {
    const url = this.vars(stack, env).DATABASE_URL;
    if (url && !url.startsWith("sqlite://")) return;
    for (const [service, x] of Object.entries(lore)) {
      if (!x.app || (x.replicas ?? 1) <= 1) continue;
      const key = appKey(memberName(stack, service), env);
      if (this.store.get(key)?.databasePath)
        throw new ControlRefusal(
          { status: 409 },
          { message: sqliteRefusal(key, x.replicas!) },
        );
    }
  }

  /**
   * Run an app service at `n` replicas, live. Kept until the compose file
   * declares another `x-lore.replicas`.
   */
  public async scale(stack: string, env: string, service: string, n: number) {
    const member = this.members(stack, env).find((m) => m.service === service);
    if (!member)
      throw new ControlRefusal(
        { status: 404 },
        { message: `${stackKey(stack, env)} has no service ${service}` },
      );
    if (member.serviceKind !== "app")
      throw new ControlRefusal(
        { status: 409 },
        {
          message: `${service} is a service Compose runs: only an app service (x-lore.app) has replicas`,
        },
      );
    const key = appKey(member.name, member.env);
    const release = this.supervisor.claim(key, "scale");
    try {
      return { key, ...(await this.supervisor.scale(member, n)) };
    } finally {
      release();
    }
  }

  /**
   * An app service: recorded, and started when it can. Blue/green when it
   * runs (new routes, network or variables), a plain start when deployed
   * but stopped, nothing before its first deploy.
   */
  protected async recordAppMember(
    stack: string,
    env: string,
    service: string,
    x: XLore,
    domains: string[],
    outcome: StackOutcome,
  ): Promise<void> {
    const name = memberName(stack, service);
    const key = appKey(name, env);
    const waiting = `${service}: waiting for its first deploy (bay apps deploy <artifact> --name ${name} --env ${env})`;
    const existing = this.store.get(key);
    if (!existing) {
      await this.store.upsert({
        name,
        env,
        domains,
        release: "",
        port: await allocatePort(this.claimedPorts()),
        runtime: "node",
        static: false,
        stack,
        service,
        serviceKind: "app",
        stackApp: x.app,
        ...(x.runtime ? { runtimeImage: x.runtime } : {}),
        ...(x.replicas
          ? { replicaCount: x.replicas, stackReplicas: x.replicas }
          : {}),
      });
      outcome.pending.push(waiting);
      return;
    }
    await this.store.patch(key, (a) => {
      a.domains = domains;
      a.stack = stack;
      a.service = service;
      a.serviceKind = "app";
      a.stackApp = x.app;
      if (x.runtime) a.runtimeImage = x.runtime;
      if (x.replicas) a.stackReplicas = x.replicas;
      else delete a.stackReplicas;
    });
    // The file's count wins; with none, the count a scale set is kept. A
    // pool that serves takes it only once the new one is ready (`replace`
    // records it), so a refused swap leaves the count it runs at.
    const recordCount = async () => {
      if (x.replicas)
        await this.store.patch(key, (a) => {
          a.replicaCount = x.replicas;
        });
    };
    const app = this.store.get(key)!;
    if (!app.release && !app.image) {
      await recordCount();
      outcome.pending.push(waiting);
      return;
    }
    if (app.stopped) return recordCount();
    // The app's own lock, as a scale or a member deploy takes it: two
    // writers of one pool would each retire what the other started.
    const release = this.supervisor.claim(key, "stack deploy");
    try {
      if (await this.supervisor.running(app))
        await this.supervisor.replace(app, x.replicas ?? replicaCountOf(app));
      else {
        await recordCount();
        await this.supervisor.start(this.store.get(key)!);
      }
    } finally {
      release();
    }
  }

  protected diff(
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
        MODEL_FILE,
      );
      if (existsSync(file)) previous = JSON.parse(readFileSync(file, "utf8"));
    }
    const same = (a: unknown, b: unknown) =>
      JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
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

  /** Keep the last revisions and the applied one; drop the rest from disk and state. */
  protected async prune(stack: string, env: string): Promise<void> {
    const record = this.get(stack, env);
    if (!record) return;
    const keep = new Set(
      record.revisions
        .map((r) => r.number)
        .sort((a, b) => b - a)
        .slice(0, KEEP_REVISIONS),
    );
    keep.add(record.revision);
    const drop = record.revisions.filter((r) => !keep.has(r.number));
    if (!drop.length) return;
    for (const r of drop)
      rmSync(this.revisionDir(stack, env, r.number), {
        recursive: true,
        force: true,
      });
    await this.mutate(stack, env, (rec) => {
      rec.revisions = rec.revisions.filter((r) => keep.has(r.number));
    });
  }

  // ------------------------------------------------------------- lifecycle

  /** Stop every service, Compose's and Bay's; durable until a start or a deploy. */
  public stop(stack: string, env: string): Promise<void> {
    return this.serial(stack, env, async () => {
      this.require(stack, env);
      for (const m of this.members(stack, env))
        if (m.serviceKind === "app" && m.release) await this.supervisor.stop(m);
      await this.composeRunner.run(
        this.dir(stack, env),
        stackProject(stack, env),
        ["stop"],
      );
      await this.mutate(stack, env, (r) => {
        r.stopped = true;
      });
      await this.syncTcp();
    });
  }

  public start(stack: string, env: string): Promise<void> {
    return this.serial(stack, env, async () => {
      this.require(stack, env);
      await this.composeRunner.run(
        this.dir(stack, env),
        stackProject(stack, env),
        ["start"],
      );
      for (const m of this.members(stack, env))
        if (m.serviceKind === "app" && m.release)
          await this.supervisor.start(m);
      await this.mutate(stack, env, (r) => {
        r.stopped = false;
      });
      await this.syncTcp();
    });
  }

  /** One service in place: Compose's through Compose, an app service through the supervisor. */
  public async service(
    verb: "start" | "stop" | "restart",
    stack: string,
    env: string,
    service: string,
  ): Promise<void> {
    const member = this.members(stack, env).find((m) => m.service === service);
    if (!member)
      throw new ControlRefusal(
        { status: 404 },
        { message: `${stackKey(stack, env)} has no service ${service}` },
      );
    if (member.serviceKind === "app") {
      if (verb === "restart") await this.supervisor.restart(member);
      else await this.supervisor[verb](member);
      return;
    }
    await this.composeRunner.run(
      this.dir(stack, env),
      stackProject(stack, env),
      [verb, service],
    );
  }

  /**
   * Take a stack environment down and forget it. Its volumes, variables
   * and registry logins are kept unless `purge`: deleting data is the one
   * thing no backup undoes, so it is never on the wire.
   */
  public destroy(stack: string, env: string, purge = false): Promise<string[]> {
    return this.serial(stack, env, async () => {
      this.require(stack, env);
      const removed: string[] = [];
      for (const m of this.members(stack, env)) {
        if (m.serviceKind === "app")
          await this.supervisor.remove(m).catch(() => {});
        await this.store.remove(appKey(m.name, m.env));
        removed.push(m.service!);
      }
      await this.composeRunner
        .run(this.dir(stack, env), stackProject(stack, env), [
          "down",
          "--remove-orphans",
          ...(purge ? ["--volumes"] : []),
        ])
        .catch((error) => this.log.warn("compose down failed", { error }));
      if (purge) rmSync(this.dir(stack, env), { recursive: true, force: true });
      else
        rmSync(join(this.dir(stack, env), "revisions"), {
          recursive: true,
          force: true,
        });
      await this.state.update((state) => {
        delete (state.stacks as unknown as Record<string, StackEnvRecord>)[
          stackKey(stack, env)
        ];
      });
      await this.syncTcp();
      return removed.sort();
    });
  }

  public async logs(
    stack: string,
    env: string,
    service: string | undefined,
    lines: number,
  ): Promise<string> {
    this.require(stack, env);
    return this.composeRunner.run(
      this.dir(stack, env),
      stackProject(stack, env),
      [
        "logs",
        "--no-color",
        "--tail",
        String(Math.min(Math.max(lines, 1), 2000)),
        ...(service ? [service] : []),
      ],
    );
  }

  /** What `bay stacks list` and Lore's inventory show. */
  public async status(): Promise<
    Array<{
      key: string;
      revision: number;
      stopped: boolean;
      services: Array<{
        service: string;
        kind: string;
        state: string;
        domains: string[];
        /** An app service's replicas, each serving or not. */
        replicas?: Array<{ index: number; healthy: boolean; restarts: number }>;
        replicaCount?: number;
      }>;
      tcp: number[];
    }>
  > {
    return Promise.all(
      this.list().map(async (e) => ({
        key: stackKey(e.stack, e.env),
        revision: e.revision,
        stopped: Boolean(e.stopped),
        tcp: Object.keys(e.tcp).map(Number),
        services: await Promise.all(
          this.members(e.stack, e.env).map(async (m) => ({
            service: m.service!,
            kind: m.serviceKind ?? "service",
            domains: m.domains,
            state:
              m.serviceKind === "app"
                ? m.release
                  ? await this.supervisor.poolStateOf(m).catch(() => "unknown")
                  : "pending"
                : await this.supervisor.docker
                    .state(containerName(appKey(m.name, m.env)))
                    .catch(() => (m.release ? "unknown" : "pending")),
            ...(m.serviceKind === "app"
              ? {
                  replicas: (
                    await this.supervisor.replicaStates(m).catch(() => [])
                  ).map((r) => ({
                    index: r.index,
                    // Serving: running, and not out of the proxy's pool.
                    healthy:
                      r.state === "running" &&
                      !this.supervisor.ejected.has(r.port),
                    restarts: r.restarts,
                  })),
                  replicaCount: replicaCountOf(m),
                }
              : {}),
          })),
        ),
      })),
    );
  }

  // ------------------------------------------------------------------- TCP

  /**
   * Open exactly the TCP ports every running stack environment asks for.
   * A TLS port serves the certificate Caddy holds for the name the client
   * asks for among the environment's domains, read on every handshake, so a
   * renewal is served from the next connection on.
   */
  public async syncTcp(): Promise<void> {
    const forwards = new Map<number, TcpForward>();
    const data = this.root ? caddyDirs(this.root).data : undefined;
    for (const e of this.list()) {
      if (e.stopped) continue;
      const names = [
        ...new Set([
          ...e.routes.map((r) => r.domain),
          ...this.members(e.stack, e.env).flatMap((m) => m.domains),
        ]),
      ];
      for (const [pub, target] of Object.entries(e.tcp)) {
        const port = Number(pub);
        if (!e.tcpTls.includes(port)) {
          forwards.set(port, { target });
          continue;
        }
        if (!data || !names.length) {
          this.log.warn(
            "A stack's TLS port has no domain to serve a certificate for",
            {
              stack: stackKey(e.stack, e.env),
              port,
            },
          );
          continue;
        }
        forwards.set(port, {
          target,
          tls: { names, certFor: (name) => caddyCertFor(data, name) },
        });
      }
    }
    for (const [port, error] of await this.tcp.sync(forwards))
      this.log.error("Could not open a stack's TCP port", { port, error });
  }
}

const sortKeys = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(sortKeys)
    : v && typeof v === "object"
      ? Object.fromEntries(
          Object.keys(v as object)
            .sort()
            .map((k) => [k, sortKeys((v as Record<string, unknown>)[k])]),
        )
      : v;
