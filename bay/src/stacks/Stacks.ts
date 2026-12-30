import { existsSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

import { AlephaError, $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";

import { AppDeployer } from "../apps/AppDeployer.ts";
import { type AppRecord, AppStore } from "../apps/AppStore.ts";
import { AppSupervisor } from "../apps/AppSupervisor.ts";
import { type ContainerGauges, DockerClient } from "../apps/DockerClient.ts";
import { ImagePruner } from "../apps/ImagePruner.ts";
import { ReplicaHealth } from "../apps/ReplicaHealth.ts";
import { HostChangeNotifier } from "../backups/HostChangeNotifier.ts";
import { ConfigStore } from "../config/ConfigStore.ts";
import { ControlRefusal } from "../control/ControlServer.ts";
import { InFlight } from "../daemon/InFlight.ts";
import { Ledger } from "../daemon/Ledger.ts";
import { resolveRoute, type XLore } from "../helpers/xlore.ts";
import { LoadedStack, type PublishedPort, type StackPlan } from "./compose.ts";
import { ComposeRunner } from "./ComposeRunner.ts";
import {
  type StackDeployOptions,
  type StackEnvRecord,
  type StackOutcome,
  type StackPlanDiff,
  type StackRevision,
  StackStore,
} from "./StackStore.ts";
import { StackTcpSync } from "./StackTcpSync.ts";
import type { TcpForwarder } from "./TcpForwarder.ts";

export type {
  StackDeployOptions,
  StackEnvRecord,
  StackOutcome,
  StackPlanDiff,
  StackRevision,
};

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
  protected static readonly UP_TIMEOUT_SECONDS = 300;

  protected readonly log = $logger();
  protected readonly config = $inject(ConfigStore);
  protected readonly store = $inject(AppStore);
  protected readonly stacks = $inject(StackStore);
  protected readonly tcpSync = $inject(StackTcpSync);
  protected readonly supervisor = $inject(AppSupervisor);
  protected readonly replicaHealth = $inject(ReplicaHealth);
  protected readonly ledger = $inject(Ledger);
  protected readonly hostChanges = $inject(HostChangeNotifier);
  protected readonly composeRunner = $inject(ComposeRunner);
  protected readonly images = $inject(ImagePruner);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly locks = new Map<string, Promise<unknown>>();
  public readonly inFlight = new InFlight();

  public static checkNames(stack: string, env: string): void {
    StackStore.checkNames(stack, env);
  }

  public get tcp(): TcpForwarder {
    return this.tcpSync.tcp;
  }

  /** Point at the apps root: the daemon's start, or a spec. */
  public use(root: string): void {
    this.stacks.use(root);
  }

  public get rootDir(): string {
    return this.stacks.rootDir;
  }

  public dir(stack: string, env: string): string {
    return this.stacks.dir(stack, env);
  }

  public revisionDir(stack: string, env: string, n: number): string {
    return this.stacks.revisionDir(stack, env, n);
  }

  public list(): StackEnvRecord[] {
    return this.stacks.list();
  }

  public get(stack: string, env: string): StackEnvRecord | undefined {
    return this.stacks.get(stack, env);
  }

  public members(stack: string, env: string): AppRecord[] {
    return this.stacks.members(stack, env);
  }

  public vars(stack: string, env: string): Record<string, string> {
    return this.stacks.vars(stack, env);
  }

  public setVars(
    stack: string,
    env: string,
    updates: Record<string, string>,
  ): string[] {
    return this.stacks.setVars(stack, env, updates);
  }

  public unsetVars(stack: string, env: string, keys: string[]): string[] {
    return this.stacks.unsetVars(stack, env, keys);
  }

  public setRegistries(
    stack: string,
    env: string,
    credentials: Array<{ host: string; username: string; password: string }>,
  ): void {
    this.stacks.setRegistries(stack, env, credentials);
  }

  public registryAuth(
    stack: string,
    env: string,
    image: string,
  ): string | undefined {
    return this.stacks.registryAuth(stack, env, image);
  }

  public setRoutes(
    stack: string,
    env: string,
    routes: Array<{ service: string; domain: string }> | undefined,
    baseDomain?: string,
  ): Promise<void> {
    return this.stacks.setRoutes(stack, env, routes, baseDomain);
  }

  public syncTcp(): Promise<void> {
    return this.tcpSync.sync();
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
    const key = StackStore.stackKey(stack, env);
    const before = this.locks.get(key) ?? Promise.resolve();
    const next = this.inFlight.track(before.catch(() => {}).then(run));
    this.locks.set(key, next);
    try {
      return await next;
    } finally {
      if (this.locks.get(key) === next) this.locks.delete(key);
    }
  }

  // ---------------------------------------------------------------- deploy

  public deploy(opts: StackDeployOptions): Promise<StackOutcome> {
    StackStore.checkNames(opts.stack, opts.env);
    // An upgrade waits for it, queued behind another deploy included (#Q5301).
    return this.ledger.run(
      `stack deploy ${StackStore.stackKey(opts.stack, opts.env)}`,
      () => this.serial(opts.stack, opts.env, () => this.deployNow(opts)),
    );
  }

  protected async deployNow(opts: StackDeployOptions): Promise<StackOutcome> {
    const { stack, env } = opts;
    this.stacks.claimDir(stack, env);
    const before = structuredClone(this.stacks.get(stack, env)) ?? {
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
            existsSync(this.stacks.revisionDir(stack, env, r.number)),
        )
      : undefined;
    if (known) opts = { ...opts, bundle: undefined, revision: known.number };
    if (opts.bundle) {
      n = Math.max(0, ...before.revisions.map((r) => r.number)) + 1;
      if (opts.dryRun) {
        dir = await this.stacks.storeBundle(opts.bundle, stack, env, -1);
        const dry = join(dirname(dir), ".dry-run");
        rmSync(dry, { recursive: true, force: true });
        renameSync(dir, dry);
        dir = dry;
        cleanup = () => rmSync(dry, { recursive: true, force: true });
      } else dir = await this.stacks.storeBundle(opts.bundle, stack, env, n);
    } else {
      const wanted = opts.revision ?? before.revision;
      if (!wanted)
        throw new ControlRefusal(
          `${StackStore.stackKey(stack, env)} has no revision yet: deploy a bundle first`,
        );
      const rev = before.revisions.find((r) => r.number === wanted);
      if (!rev)
        throw new ControlRefusal(
          `${StackStore.stackKey(stack, env)} has no revision ${wanted}`,
        );
      n = rev.number;
      recorded = rev.digests;
      dir = this.stacks.revisionDir(stack, env, n);
    }

    try {
      const project = AppStore.stackProject(stack, env);
      const loaded = await LoadedStack.load(
        dir,
        project,
        this.stacks.vars(stack, env),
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
      const used = this.stacks.claimedPorts();
      const published = await loaded.rewritePorts(async (service, target) => {
        const key = `${service}:${target}`;
        if (hostPorts[key]) return hostPorts[key]!;
        const port = await AppDeployer.allocatePort(used);
        used.add(port);
        hostPorts[key] = port;
        return port;
      });

      // Snapshotted before images are pinned: a plan compares what the
      // files say, so an unchanged tag is unchanged even when it now
      // resolves anew.
      const snapshot = loaded.comparable(lore);
      const plan = this.stacks.diff(stack, env, before, snapshot);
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
      for (const old of this.stacks.members(stack, env)) {
        if (current.has(old.service!)) continue;
        if (old.serviceKind === "app")
          await this.supervisor.remove(old).catch(() => {});
        await this.store.remove(AppStore.appKey(old.name, old.env));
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
          const name = StackStore.memberName(stack, service);
          const existing = this.store.get(AppStore.appKey(name, env));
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
            name: StackStore.memberName(stack, service),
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
      await this.stacks.mutate(stack, env, (record) => {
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
      this.stacks.writeModelSnapshot(dir, snapshot);
      await this.tcpSync.sync();
      await this.images.remove(await this.stacks.prune(stack, env));
      this.hostChanges.notify(
        `stack-deploy:${StackStore.stackKey(stack, env)}`,
      );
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
            `service ${service} routes "${label}", but ${StackStore.stackKey(stack, env)} has no base domain: bay set apps:baseDomain, or give the environment one`,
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
        const ours = this.stacks
          .members(stack, env)
          .some((m) => AppStore.appKey(m.name, m.env) === owner);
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
      for (const e of this.stacks.list()) {
        if (e.stack === stack && e.env === env) continue;
        if (String(x.tcp) in e.tcp)
          throw new ControlRefusal(
            `service ${service}: TCP port ${x.tcp} is already opened for ${StackStore.stackKey(e.stack, e.env)}`,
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
        .json("GET", `/images/${encodeURIComponent(image)}/json`)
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
          docker.resolveDigest(
            image,
            this.stacks.registryAuth(stack, env, image),
          ),
        local,
      );
    for (const service of Object.keys(pinned).sort()) {
      const ref = pinned[service]!;
      const svc = loaded.serviceDefs[service] ?? {};
      try {
        if (svc.pull_policy === "never" || ref.startsWith("sha256:"))
          await local(ref);
        else
          await docker.ensureImage(
            ref,
            this.stacks.registryAuth(stack, env, ref),
          );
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
    const plan: StackPlan = {
      containerNames: {},
      images,
      ports,
      apps: [],
      boundLogs: loaded.unboundedLogs(),
    };
    for (const service of loaded.services) {
      if (lore[service]!.app) plan.apps.push(service);
      else
        plan.containerNames[service] = DockerClient.containerName(
          AppStore.appKey(StackStore.memberName(stack, service), env),
        );
    }
    // The network the app services join, created even when Compose runs nothing.
    const network = `${AppStore.stackProject(stack, env)}_default`;
    const exists = await this.supervisor.docker
      .json("GET", `/networks/${network}`)
      .catch(() => undefined);
    if (!exists)
      await this.supervisor.docker.request("POST", "/networks/create", {
        body: {
          Name: network,
          Driver: "bridge",
          Labels: {
            "com.docker.compose.project": AppStore.stackProject(stack, env),
            "com.docker.compose.network": "default",
          },
        },
      });
    await loaded.up(plan, Stacks.UP_TIMEOUT_SECONDS);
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
        this.stacks.revisionDir(before.stack, before.env, before.revision),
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
        stack: StackStore.stackKey(before.stack, before.env),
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
    const url = this.stacks.vars(stack, env).DATABASE_URL;
    if (url && !url.startsWith("sqlite://")) return;
    for (const [service, x] of Object.entries(lore)) {
      if (!x.app || (x.replicas ?? 1) <= 1) continue;
      const key = AppStore.appKey(StackStore.memberName(stack, service), env);
      if (this.store.get(key)?.databasePath)
        throw new ControlRefusal(
          { status: 409 },
          { message: AppStore.sqliteRefusal(key, x.replicas!) },
        );
    }
  }

  /**
   * Run an app service at `n` replicas, live. Kept until the compose file
   * declares another `x-lore.replicas`.
   */
  public async scale(stack: string, env: string, service: string, n: number) {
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
    if (member.serviceKind !== "app")
      throw new ControlRefusal(
        { status: 409 },
        {
          message: `${service} is a service Compose runs: only an app service (x-lore.app) has replicas`,
        },
      );
    const key = AppStore.appKey(member.name, member.env);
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
    const name = StackStore.memberName(stack, service);
    const key = AppStore.appKey(name, env);
    const waiting = `${service}: waiting for its first deploy (bay apps deploy <artifact> --name ${name} --env ${env})`;
    const existing = this.store.get(key);
    if (!existing) {
      await this.store.upsert({
        name,
        env,
        domains,
        release: "",
        port: await AppDeployer.allocatePort(this.stacks.claimedPorts()),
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
      if (x.runtime && a.runtime !== "image") a.runtimeImage = x.runtime;
      if (x.replicas) a.stackReplicas = x.replicas;
      else delete a.stackReplicas;
    });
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
    const release = this.supervisor.claim(key, "stack deploy");
    try {
      if (await this.supervisor.running(app))
        await this.supervisor.replace(
          app,
          x.replicas ?? AppStore.replicaCountOf(app),
        );
      else {
        await recordCount();
        await this.supervisor.start(this.store.get(key)!);
      }
    } finally {
      release();
    }
  }

  // ------------------------------------------------------------- lifecycle

  /** Stop every service, Compose's and Bay's; durable until a start or a deploy. */
  public stop(stack: string, env: string): Promise<void> {
    return this.serial(stack, env, async () => {
      this.stacks.require(stack, env);
      for (const m of this.stacks.members(stack, env))
        if (m.serviceKind === "app" && m.release) await this.supervisor.stop(m);
      await this.composeRunner.run(
        this.stacks.dir(stack, env),
        AppStore.stackProject(stack, env),
        ["stop"],
      );
      await this.stacks.mutate(stack, env, (r) => {
        r.stopped = true;
      });
      await this.tcpSync.sync();
    });
  }

  public start(stack: string, env: string): Promise<void> {
    return this.serial(stack, env, async () => {
      this.stacks.require(stack, env);
      await this.composeRunner.run(
        this.stacks.dir(stack, env),
        AppStore.stackProject(stack, env),
        ["start"],
      );
      for (const m of this.stacks.members(stack, env))
        if (m.serviceKind === "app" && m.release)
          await this.supervisor.start(m);
      await this.stacks.mutate(stack, env, (r) => {
        r.stopped = false;
      });
      await this.tcpSync.sync();
    });
  }

  /** One service in place: Compose's through Compose, an app service through the supervisor. */
  public async service(
    verb: "start" | "stop" | "restart",
    stack: string,
    env: string,
    service: string,
  ): Promise<void> {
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
    if (member.serviceKind === "app") {
      if (verb === "restart") await this.supervisor.restart(member);
      else await this.supervisor[verb](member);
      return;
    }
    await this.composeRunner.run(
      this.stacks.dir(stack, env),
      AppStore.stackProject(stack, env),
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
      this.stacks.require(stack, env);
      const removed: string[] = [];
      for (const m of this.stacks.members(stack, env)) {
        if (m.serviceKind === "app")
          await this.supervisor.remove(m).catch(() => {});
        await this.store.remove(AppStore.appKey(m.name, m.env));
        removed.push(m.service!);
      }
      await this.composeRunner
        .run(this.stacks.dir(stack, env), AppStore.stackProject(stack, env), [
          "down",
          "--remove-orphans",
          ...(purge ? ["--volumes"] : []),
        ])
        .catch((error) => this.log.warn("compose down failed", { error }));
      if (purge)
        rmSync(this.stacks.dir(stack, env), { recursive: true, force: true });
      else
        rmSync(join(this.stacks.dir(stack, env), "revisions"), {
          recursive: true,
          force: true,
        });
      await this.stacks.removeRecord(stack, env);
      await this.tcpSync.sync();
      return removed.sort();
    });
  }

  public async logs(
    stack: string,
    env: string,
    service: string | undefined,
    lines: number,
  ): Promise<string> {
    this.stacks.require(stack, env);
    return this.composeRunner.run(
      this.stacks.dir(stack, env),
      AppStore.stackProject(stack, env),
      [
        "logs",
        "--no-color",
        "--tail",
        String(Math.min(Math.max(lines, 1), 2000)),
        ...(service ? [service] : []),
      ],
    );
  }

  /** A service's start time, restarts and memory, over its replicas for an app. */
  protected async gaugesOf(member: AppRecord): Promise<ContainerGauges> {
    const containers =
      member.serviceKind === "app"
        ? (member.replicas ?? []).map((r) => r.container)
        : [
            DockerClient.containerName(
              AppStore.appKey(member.name, member.env),
            ),
          ];
    return DockerClient.sumGauges(
      await Promise.all(
        containers.map((name) => this.supervisor.docker.gauges(name)),
      ),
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
        /** When it started, its restarts and its memory: absent unless running. */
        startedAt?: string;
        restarts?: number;
        memoryBytes?: number;
      }>;
      tcp: number[];
    }>
  > {
    return Promise.all(
      this.stacks.list().map(async (e) => ({
        key: StackStore.stackKey(e.stack, e.env),
        revision: e.revision,
        stopped: Boolean(e.stopped),
        tcp: Object.keys(e.tcp).map(Number),
        services: await Promise.all(
          this.stacks.members(e.stack, e.env).map(async (m) => ({
            service: m.service!,
            kind: m.serviceKind ?? "service",
            domains: m.domains,
            state:
              m.serviceKind === "app"
                ? m.release
                  ? await this.supervisor.poolStateOf(m).catch(() => "unknown")
                  : "pending"
                : await this.supervisor.docker
                    .state(
                      DockerClient.containerName(
                        AppStore.appKey(m.name, m.env),
                      ),
                    )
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
                      !this.replicaHealth.isEjected(r.port),
                    restarts: r.restarts,
                  })),
                  replicaCount: AppStore.replicaCountOf(m),
                }
              : {}),
            ...(await this.gaugesOf(m)),
          })),
        ),
      })),
    );
  }
}
