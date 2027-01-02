import { createHash } from "node:crypto";
import {
  chmodSync,
  chownSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { AlephaError, $hook, $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { HttpClient } from "alepha/server";

import { AppProxy } from "../apps/AppProxy.ts";
import { AppStore } from "../apps/AppStore.ts";
import { AppSupervisor } from "../apps/AppSupervisor.ts";
import { DockerClient } from "../apps/DockerClient.ts";
import { ConfigStore } from "../config/ConfigStore.ts";
import { StateStore } from "../config/StateStore.ts";
import { AtomicFileWriter } from "../core/AtomicFileWriter.ts";
import { BayDaemon } from "../daemon/BayDaemon.ts";
import { InFlight } from "../daemon/InFlight.ts";
import { appsRestartOn } from "../helpers/appsRestartOn.ts";
import {
  ADMIN_SOCKET_MOUNT,
  caddyDirs,
  caddyfile,
  caddySpec,
  CADDY_KEY,
  type CertExpiry,
  certExpiries,
} from "../helpers/caddy.ts";
import {
  FRONT_DOOR,
  FRONT_DOOR_PORT,
  nftInstalled,
  nftRemoval,
  nftRuleset,
  parseReady,
  type Readiness,
  REPLICA_METRICS_PORT,
  REPLICA_UID,
  replicaAddress,
  replicaAddresses,
  replicaKey,
  replicaSpec,
  TOKEN_FILE,
  tokenSerial,
  ufwRule,
} from "../helpers/frontDoor.ts";
import { MachineInventory } from "../link/MachineInventory.ts";
import type { BayConfig } from "../schemas/configSchema.ts";
import { HostCommands } from "./HostCommands.ts";
import { TrustedPeers } from "./TrustedPeers.ts";

export type IngressMode = "cloudflare" | "caddy" | "none";

/** What `state.json` and the inventory say of the ingress. */
export interface IngressReport {
  mode: IngressMode;
  ok: boolean;
  error?: string;
  at: string;
  replicas?: Array<{ key: string; ready: boolean; connections: number }>;
  certs?: CertExpiry[];
  domains?: number;
}

export class IngressSupervisor {
  /** The most replicas a tunnel runs (the config's own ceiling). */
  protected static readonly MAX_REPLICAS = 4;
  protected readonly log = $logger();
  protected readonly config = $inject(ConfigStore);
  protected readonly state = $inject(StateStore);
  protected readonly files = $inject(AtomicFileWriter);
  protected readonly daemon = $inject(BayDaemon);
  protected readonly store = $inject(AppStore);
  protected readonly proxy = $inject(AppProxy);
  protected readonly trustedPeers = $inject(TrustedPeers);
  protected readonly supervisor = $inject(AppSupervisor);
  protected readonly inventory = $inject(MachineInventory);
  protected readonly host = $inject(HostCommands);
  protected readonly http = $inject(HttpClient);
  protected readonly dateTime = $inject(DateTimeProvider);

  protected root?: string;
  protected running = false;
  protected queue: Promise<void> = Promise.resolve();
  /** The passes queued or running: the stop waits for them. */
  protected readonly inFlight = new InFlight();
  protected timer?: ReturnType<typeof setInterval>;
  protected debounce?: ReturnType<typeof setTimeout>;
  /** The mode the last pass applied; unset until the first, which cleans up. */
  protected applied?: IngressMode;
  protected lastCaddyfile?: string;
  protected report?: IngressReport;

  /** How long the replica check and the restart of a stopped one wait. */
  public checkEveryMs = 30_000;
  protected subscribed = false;

  protected readonly onConfigure = $hook({
    on: "configure",
    handler: () => {
      this.daemon.register({
        name: "front-door",
        overlap: true,
        start: ({ takingOver }) => {
          if (takingOver) this.openFrontDoor();
        },
        // The proxy closes every listener of its own.
        stop: () => {},
      });
      this.daemon.register({
        name: "ingress",
        // Running, it follows the config itself (and tears down when apps goes
        // off); stopped because apps was off, it starts when apps comes on.
        restartOn: (next, previous) =>
          !this.running && appsRestartOn(next, previous) && next.apps.enabled,
        start: async ({ paths }) => {
          const apps = this.config.current.apps;
          if (!apps.enabled || this.config.platform !== "linux") return;
          this.root = apps.dataDir ?? paths.dataDir;
          this.running = true;
          if (!this.subscribed) {
            // Once: a restart (`restartOn`) starts this part again.
            this.subscribed = true;
            this.config.onChange(() => this.schedule(0));
            this.store.onChange(() => this.schedule(500));
          }
          await this.reconcile();
          this.timer = setInterval(() => void this.check(), this.checkEveryMs);
        },
        stop: async () => {
          this.running = false;
          if (this.timer) clearInterval(this.timer);
          if (this.debounce) clearTimeout(this.debounce);
          // The pass in flight outlives no stop (#Q5258): its report is
          // written while the state store still takes writes.
          if (!(await this.inFlight.drain())) {
            this.log.warn(
              "An ingress pass was still running when Bay stopped: its report is not recorded",
            );
          }
        },
      });
      this.inventory.register("ingress", async () =>
        this.report ? { ...this.report } : undefined,
      );
    },
  });

  public get docker(): DockerClient {
    return this.supervisor.docker;
  }

  /** Point the supervisor at a root without the daemon: specs. */
  public use(root: string): void {
    this.root = root;
    this.running = true;
  }

  public get current(): IngressReport | undefined {
    return this.report;
  }

  protected schedule(delayMs: number): void {
    if (!this.running) return;
    if (this.debounce) clearTimeout(this.debounce);
    this.debounce = setTimeout(() => void this.reconcile(), delayMs);
  }

  /** One pass: tear down the mode that left, apply the one configured. */
  public reconcile(): Promise<void> {
    const next = this.inFlight.track(this.queue.then(() => this.pass()));
    this.queue = next.catch(() => {});
    return next;
  }

  protected async pass(): Promise<void> {
    if (!this.root) return;
    const config = this.config.current;
    const mode: IngressMode = config.apps.enabled
      ? config.apps.ingress.mode
      : "none";
    try {
      if (this.applied !== mode) await this.teardown(mode);
      if (mode === "cloudflare") await this.applyCloudflare(config);
      else if (mode === "caddy") await this.applyCaddy(config);
      else await this.publish({ mode, ok: true });
      this.applied = mode;
    } catch (error) {
      const message = (error as Error).message;
      this.log.error("The ingress could not be applied", { mode, error });
      await this.publish({ mode, ok: false, error: message });
    }
  }

  /** Every mode but `keep` is removed: containers, listener, nftables, ufw. */
  protected async teardown(keep: IngressMode): Promise<void> {
    if (keep !== "cloudflare") await this.removeCloudflare();
    if (keep !== "caddy") await this.removeCaddy();
    if (keep === "none") this.trustedPeers.clear();
  }

  // ---------------------------------------------------------------------
  // cloudflare
  // ---------------------------------------------------------------------

  protected get tokenDir(): string {
    return join(this.root!, "ingress", "cloudflared");
  }

  protected async applyCloudflare(config: BayConfig): Promise<void> {
    const cf = config.apps.ingress.cloudflare;
    const token = cf.tunnelToken?.trim();
    if (!token) {
      throw new AlephaError(
        "cloudflare ingress has no tunnel token: Lore sets it when the machine's ingress names a Cloudflare Account (lore machine ingress set <machine> --mode cloudflare --account <id>), or bay set apps:ingress:cloudflare:tunnelToken -",
      );
    }
    await this.docker.ensureNetwork(FRONT_DOOR);
    // The table first: no replica ever runs unconfined.
    const nft = await this.host.run(["nft", "-f", "-"], nftRuleset());
    if (nft.code !== 0) throw new AlephaError(`nft: ${nft.output}`);
    await this.openUfw();
    this.proxy.listen(FRONT_DOOR.gateway, FRONT_DOOR_PORT);
    this.writeToken(token);

    const count = cf.replicas;
    const serial = tokenSerial(token);
    this.trustedPeers.set(replicaAddresses(count));
    for (let i = 1; i <= count; i++) {
      const spec = replicaSpec(i, this.tokenDir, serial);
      const name = DockerClient.containerName(spec.key);
      const reason = await this.docker.adoptable(name, spec);
      if (!reason) continue;
      this.log.info("Starting a tunnel replica", { replica: i, reason });
      await this.docker.create(name, spec);
      // One at a time: the other keeps the tunnel while this one connects.
      await this.waitReady(i, 30_000);
    }
    for (let i = count + 1; i <= IngressSupervisor.MAX_REPLICAS; i++)
      await this.docker.removeContainer(
        DockerClient.containerName(replicaKey(i)),
      );
    await this.publish(await this.cloudflareReport(count));
  }

  /**
   * Listen on the front door beside the Bay this one replaces: the first
   * pass comes once that one has left, and until then the tunnel would find
   * nobody there (#Q6668). The network, the firewall and the replicas are the
   * predecessor's and still in place.
   */
  protected openFrontDoor(): void {
    const { apps } = this.config.current;
    if (this.config.platform !== "linux" || !apps.enabled) return;
    if (apps.ingress.mode !== "cloudflare") return;
    this.trustedPeers.set(replicaAddresses(apps.ingress.cloudflare.replicas));
    try {
      this.proxy.listen(FRONT_DOOR.gateway, FRONT_DOOR_PORT);
    } catch (error) {
      // No network yet: the first pass creates it, then listens.
      this.log.debug("The front door is not there to share", { error });
    }
  }

  /**
   * The token's folder and file belong to the replicas' user (0500, 0400),
   * inside `ingress/`, which only root opens. Replaced by a rename, so a
   * restarted replica reads the new one through its folder mount.
   */
  protected writeToken(token: string): void {
    const parent = join(this.root!, "ingress");
    mkdirSync(parent, { recursive: true, mode: 0o700 });
    chmodSync(parent, 0o700);
    mkdirSync(this.tokenDir, { recursive: true });
    const file = join(this.tokenDir, TOKEN_FILE);
    if (existsSync(file) && readFileSync(file, "utf8") === token) {
      // Enforce replica ownership and mode even when content matches (e.g.
      // after `bay host restore` writes files 0600 root:root).
      chmodSync(file, 0o400);
      this.own(file);
      chmodSync(this.tokenDir, 0o500);
      this.own(this.tokenDir);
      return;
    }
    chmodSync(this.tokenDir, 0o700);
    this.files.writeSync(file, token, {
      mode: 0o400,
      chown: { uid: REPLICA_UID, gid: REPLICA_UID, ignoreError: true },
    });
    chmodSync(this.tokenDir, 0o500);
    this.own(this.tokenDir);
  }

  /** chown to the replicas' user; a Bay that is not root keeps its own. */
  protected own(path: string): void {
    try {
      chownSync(path, REPLICA_UID, REPLICA_UID);
    } catch {}
  }

  protected async openUfw(): Promise<void> {
    if (!this.host.installed("ufw")) return;
    const result = await this.host.run([
      "ufw",
      "allow",
      ...ufwRule(),
      "comment",
      "bay ingress",
    ]);
    if (result.code !== 0) throw new AlephaError(`ufw: ${result.output}`);
  }

  protected async removeCloudflare(): Promise<void> {
    for (let i = 1; i <= IngressSupervisor.MAX_REPLICAS; i++)
      await this.docker
        .removeContainer(DockerClient.containerName(replicaKey(i)))
        .catch(() => {});
    await this.proxy.unlisten(FRONT_DOOR.gateway, FRONT_DOOR_PORT);
    if (this.host.installed("nft")) {
      const listing = await this.host.run([
        "nft",
        "list",
        "table",
        "inet",
        "bay_frontdoor",
      ]);
      if (listing.code === 0)
        await this.host.run(["nft", "-f", "-"], nftRemoval());
    }
    if (this.host.installed("ufw"))
      await this.host.run(["ufw", "delete", "allow", ...ufwRule()]);
    if (this.root && existsSync(this.tokenDir)) {
      // 0500 keeps the replicas' user from writing; unlinking needs write.
      chmodSync(this.tokenDir, 0o700);
      rmSync(this.tokenDir, { recursive: true, force: true });
    }
    await this.docker.removeNetwork(FRONT_DOOR.name).catch(() => {});
  }

  /** One replica's `/ready`, on its own address. */
  public async ready(i: number): Promise<Readiness> {
    try {
      const response = await fetch(
        `http://${replicaAddress(i)}:${REPLICA_METRICS_PORT}/ready`,
        { signal: AbortSignal.timeout(2000) },
      );
      const body = await response.json().catch(() => ({}));
      return parseReady(response.status, body);
    } catch (error) {
      return { ready: false, connections: 0, error: (error as Error).message };
    }
  }

  protected async waitReady(i: number, timeoutMs: number): Promise<void> {
    const deadline = this.dateTime.nowMillis() + timeoutMs;
    while (this.dateTime.nowMillis() < deadline) {
      if ((await this.ready(i)).ready) return;
      await this.dateTime.wait(1000);
    }
    this.log.warn("A tunnel replica is not connected yet", { replica: i });
  }

  protected async cloudflareReport(count: number): Promise<IngressReport> {
    const replicas = [];
    for (let i = 1; i <= count; i++) {
      const readiness = await this.ready(i);
      replicas.push({
        key: replicaKey(i),
        ready: readiness.ready,
        connections: readiness.connections,
      });
    }
    const connected = replicas.filter((r) => r.ready).length;
    return {
      mode: "cloudflare",
      ok: connected > 0,
      replicas,
      ...(connected === 0
        ? { error: "no tunnel replica holds a connection to Cloudflare" }
        : {}),
      at: this.dateTime.nowISOString(),
    };
  }

  // ---------------------------------------------------------------------
  // caddy
  // ---------------------------------------------------------------------

  protected async applyCaddy(config: BayConfig): Promise<void> {
    const caddy = config.apps.ingress.caddy;
    const dirs = caddyDirs(this.root!);
    for (const dir of [dirs.config, dirs.data, dirs.state, dirs.admin])
      mkdirSync(dir, { recursive: true, mode: 0o700 });
    const domains = this.store.list().flatMap((app) => app.domains);
    const text = caddyfile({
      domains,
      upstream: `127.0.0.1:${config.apps.proxy.port}`,
      ...(caddy.acmeEmail ? { acmeEmail: caddy.acmeEmail } : {}),
      ...(caddy.acmeCa ? { acmeCa: caddy.acmeCa } : {}),
      httpPort: caddy.httpPort,
      httpsPort: caddy.httpsPort,
    });
    const file = join(dirs.config, "Caddyfile");
    const changed = !existsSync(file) || readFileSync(file, "utf8") !== text;
    if (changed) writeFileSync(file, text, { mode: 0o644 });

    // The serial is the global block only: a new domain is a reload, never
    // a new container; a new port, CA or email is a restart.
    const global = text.slice(0, text.indexOf("\n}\n"));
    const serial = createHash("sha256")
      .update(global)
      .digest("hex")
      .slice(0, 12);
    const spec = caddySpec(dirs, serial);
    const name = DockerClient.containerName(CADDY_KEY);
    const reason = await this.docker.adoptable(name, spec);
    if (reason) {
      this.log.info("Starting Caddy", { reason });
      await this.docker.create(name, spec);
    } else if (changed || this.lastCaddyfile !== text) {
      await this.reloadCaddy(text);
    }
    this.lastCaddyfile = text;
    this.trustedPeers.set(["127.0.0.1", "::1"]);
    await this.publish({
      mode: "caddy",
      ok: true,
      domains: new Set(domains).size,
      certs: certExpiries(dirs.data),
    });
  }

  /** Zero downtime: the new Caddyfile through the admin socket's `/load`. */
  protected async reloadCaddy(text: string): Promise<void> {
    const socket = join(
      caddyDirs(this.root!).admin,
      ADMIN_SOCKET_MOUNT.split("/").pop()!,
    );
    const response = await this.http.fetchRaw("http://caddy/load", {
      method: "POST",
      unix: socket,
      headers: { "content-type": "text/caddyfile" },
      body: text,
      timeout: 30_000,
    });
    if (!response.ok)
      throw new AlephaError(`caddy reload: ${(await response.text()).trim()}`);
  }

  protected async removeCaddy(): Promise<void> {
    await this.docker
      .removeContainer(DockerClient.containerName(CADDY_KEY))
      .catch(() => {});
    this.lastCaddyfile = undefined;
  }

  // ---------------------------------------------------------------------

  /** Every 30 s: restart a replica that stopped, refresh the report. */
  public check(): Promise<void> {
    const next = this.inFlight.track(this.queue.then(() => this.checkPass()));
    this.queue = next.catch(() => {});
    return next;
  }

  protected async checkPass(): Promise<void> {
    const config = this.config.current;
    if (this.applied === "cloudflare") {
      const count = config.apps.ingress.cloudflare.replicas;
      // A ruleset flushed under Bay (`nft flush ruleset`, a firewall reload)
      // takes the confinement with it: put it back before anything starts.
      if (!(await this.nftInstalled())) {
        this.log.warn("The tunnel's nftables table was gone, applying it");
        const nft = await this.host.run(["nft", "-f", "-"], nftRuleset());
        if (nft.code !== 0) {
          for (let i = 1; i <= count; i++)
            await this.docker
              .request(
                "POST",
                `/containers/${DockerClient.containerName(replicaKey(i))}/stop`,
              )
              .catch(() => {});
          await this.publish({
            mode: "cloudflare",
            ok: false,
            error: `nft: ${nft.output}; the replicas are stopped`,
          });
          return;
        }
      }
      for (let i = 1; i <= count; i++) {
        const name = DockerClient.containerName(replicaKey(i));
        if (!(await this.docker.running(name).catch(() => false))) {
          this.log.warn("A tunnel replica stopped, starting it", {
            replica: i,
          });
          await this.docker
            .request("POST", `/containers/${name}/start`)
            .catch((error) =>
              this.log.error("A tunnel replica did not start", { error }),
            );
        }
      }
      await this.publish(await this.cloudflareReport(count));
    } else if (this.applied === "caddy" && this.report) {
      await this.publish({
        ...this.report,
        certs: certExpiries(caddyDirs(this.root!).data),
      });
    }
  }

  /** Whether `nft` holds Bay's table, for `bay doctor`. */
  public async nftInstalled(): Promise<boolean> {
    const listing = await this.host.run([
      "nft",
      "list",
      "table",
      "inet",
      "bay_frontdoor",
    ]);
    return listing.code === 0 && nftInstalled(listing.output);
  }

  protected async publish(
    report: Omit<IngressReport, "at"> & { at?: string },
  ): Promise<void> {
    const full: IngressReport = {
      ...report,
      at: this.dateTime.nowISOString(),
    };
    this.report = full;
    // The first pass is part of the start, and nobody awaits the later ones.
    await this.state.record((state) => {
      state.ingress = { ...full };
    });
  }
}
