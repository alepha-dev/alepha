import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Alepha } from "alepha";

import { AppProxy } from "../src/apps/AppProxy.ts";
import { AppStore, type AppRecord } from "../src/apps/AppStore.ts";
import { AppSupervisor } from "../src/apps/AppSupervisor.ts";
import {
  type ContainerSpec,
  DockerClient,
  type NetworkSpec,
} from "../src/apps/DockerClient.ts";
import { ConfigStore } from "../src/config/ConfigStore.ts";
import { StateStore } from "../src/config/StateStore.ts";
import type { BayPathSet } from "../src/core/BayPaths.ts";
import { BayDaemon, type DaemonPart } from "../src/daemon/BayDaemon.ts";
import {
  CADDY_KEY,
  caddyDirs,
  caddyfile,
  caddySpec,
  certExpiries,
  EDGE_HEADER_PATTERNS,
} from "../src/helpers/caddy.ts";
import {
  FRONT_DOOR,
  FRONT_DOOR_PORT,
  nftInstalled,
  nftRuleset,
  parseReady,
  replicaAddress,
  replicaKey,
  replicaSpec,
  tokenSerial,
} from "../src/helpers/frontDoor.ts";
import { HostCommands } from "../src/ingress/HostCommands.ts";
import { IngressSupervisor } from "../src/ingress/IngressSupervisor.ts";
import { TrustedPeers } from "../src/ingress/TrustedPeers.ts";

describe("the front door's pieces", () => {
  it("confines the replicas: the listener, the edge on 7844 and two resolvers, nothing else", () => {
    const rules = nftRuleset();
    expect(
      rules.startsWith(
        "add table inet bay_frontdoor\ndelete table inet bay_frontdoor\n",
      ),
    ).toBe(true);
    expect(rules).toContain(
      `iifname "bay-cfd0" ip daddr 10.254.254.1 tcp dport ${FRONT_DOOR_PORT} accept`,
    );
    expect(rules).toContain("th dport 7844 accept");
    expect(rules).toContain("ip daddr { 1.1.1.1, 1.0.0.1 }");
    expect(rules).toContain("192.168.0.0/16");
    // Each chain ends on a drop for the bridge, after its accepts.
    const input = rules.slice(
      rules.indexOf("chain input"),
      rules.indexOf("chain forward"),
    );
    expect(input.trim().split("\n").at(-2)?.trim()).toBe(
      'iifname "bay-cfd0" drop',
    );
    expect(nftInstalled(rules)).toBe(true);
    expect(nftInstalled("table inet bay_frontdoor {}")).toBe(false);
  });

  it("runs a replica hardened, at its fixed address, the token from a read-only folder", () => {
    const spec = replicaSpec(
      2,
      "/var/lib/bay/ingress/cloudflared",
      tokenSerial("tok"),
    );
    const body = DockerClient.createBody(spec);
    expect(body.HostConfig).toMatchObject({
      NetworkMode: "bay-frontdoor",
      CapDrop: ["ALL"],
      ReadonlyRootfs: true,
      Dns: ["1.1.1.1", "1.0.0.1"],
      RestartPolicy: { Name: "no" },
      Memory: 256 * 1024 * 1024,
    });
    expect(body.NetworkingConfig.EndpointsConfig["bay-frontdoor"]).toEqual({
      IPAMConfig: { IPv4Address: "10.254.254.3" },
    });
    expect(body.HostConfig.Mounts).toEqual([
      {
        Type: "bind",
        Source: "/var/lib/bay/ingress/cloudflared",
        Target: "/run/cloudflared",
        ReadOnly: true,
      },
    ]);
    // The token is never in the definition, only its serial.
    expect(JSON.stringify(body)).not.toContain('"tok"');
    expect(body.Env).toEqual([`BAY_TOKEN_SERIAL=${tokenSerial("tok")}`]);
    expect(body.Cmd).toContain("--token-file");
  });

  it("reads a replica's readiness", () => {
    expect(parseReady(200, { readyConnections: 4 })).toEqual({
      ready: true,
      connections: 4,
    });
    expect(parseReady(503, { readyConnections: 0 }).ready).toBe(false);
  });
});

describe("the Caddy ingress's pieces", () => {
  it("writes one site for every domain, held 5 s, HTTP/3, admin on a socket", () => {
    const text = caddyfile({
      domains: [
        "B.example.app",
        "a.example.app",
        "a.example.app",
        "bad domain",
      ],
      upstream: "127.0.0.1:8080",
      acmeEmail: "ops@example.app",
      acmeCa: "https://acme-staging-v02.api.letsencrypt.org/directory",
      httpPort: 80,
      httpsPort: 443,
    });
    expect(text).toContain("\tadmin unix//run/caddy-admin/admin.sock");
    expect(text).toContain(
      "\tacme_ca https://acme-staging-v02.api.letsencrypt.org/directory",
    );
    expect(text).toContain("\t\tprotocols h1 h2 h3");
    expect(text).toContain("a.example.app, b.example.app {");
    expect(text).toContain("\treverse_proxy 127.0.0.1:8080 {");
    expect(text).toContain("\t\tlb_try_duration 5s");
    expect(text).not.toContain("bad domain");
    expect(
      caddyfile({
        domains: [],
        upstream: "127.0.0.1:8080",
        httpPort: 80,
        httpsPort: 443,
      }),
    ).not.toContain("reverse_proxy");
  });

  it("strips every edge header a visitor sends, and names the real peer in Cf-Connecting-Ip (#Q5194)", () => {
    const text = caddyfile({
      domains: ["a.example.app"],
      upstream: "127.0.0.1:8080",
      httpPort: 80,
      httpsPort: 443,
    });
    for (const pattern of EDGE_HEADER_PATTERNS)
      expect(text).toContain(`\trequest_header -${pattern}\n`);
    expect(text).toContain("\t\theader_up Cf-Connecting-Ip {remote_host}\n");
    // Removed before the proxy: the header_up sets the only value Bay sees.
    expect(text.indexOf("request_header -Cf-*")).toBeLessThan(
      text.indexOf("reverse_proxy"),
    );
    // Every header Bay drops from an untrusted peer is one Caddy removes.
    const covers = (name: string) =>
      EDGE_HEADER_PATTERNS.some((p) =>
        p.endsWith("*")
          ? name.startsWith(p.slice(0, -1).toLowerCase())
          : name === p.toLowerCase(),
      );
    for (const name of [
      "cf-connecting-ip",
      "cf-connecting-ipv6",
      "cf-ipcountry",
      "cf-ipcity",
      "cf-region-code",
      "true-client-ip",
      "x-vercel-ip-country",
      "cloudfront-viewer-address",
    ]) {
      expect(AppProxy.isEdgeHeader(name)).toBe(true);
      expect(covers(name)).toBe(true);
    }
  });

  it("runs Caddy on the host's network with only NET_BIND_SERVICE", () => {
    const body = DockerClient.createBody(
      caddySpec(caddyDirs("/srv/bay"), "s1"),
    );
    expect(body.HostConfig).toMatchObject({
      NetworkMode: "host",
      CapDrop: ["ALL"],
      CapAdd: ["NET_BIND_SERVICE"],
      ReadonlyRootfs: true,
      RestartPolicy: { Name: "always" },
    });
    expect(
      body.HostConfig.Mounts.find((m: any) => m.Target === "/etc/caddy")
        .ReadOnly,
    ).toBe(true);
    expect(body.NetworkingConfig).toBeUndefined();
  });

  it("reads every certificate's expiry off Caddy's data folder, newest per domain and CA kept apart", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bay-certs-"));
    try {
      const make = async (ca: string, name: string, days: number) => {
        const folder = join(dir, "caddy", "certificates", ca, name);
        mkdirSync(folder, { recursive: true });
        const proc = Bun.spawn(
          [
            "openssl",
            "req",
            "-x509",
            "-newkey",
            "ec",
            "-pkeyopt",
            "ec_paramgen_curve:P-256",
            "-nodes",
            "-keyout",
            join(folder, `${name}.key`),
            "-out",
            join(folder, `${name}.crt`),
            "-days",
            String(days),
            "-subj",
            `/CN=${name}`,
          ],
          { stdout: "ignore", stderr: "ignore" },
        );
        expect(await proc.exited).toBe(0);
      };
      await make("acme-v02.api.letsencrypt.org-directory", "a.example.app", 30);
      await make(
        "acme-staging-v02.api.letsencrypt.org-directory",
        "a.example.app",
        90,
      );
      await make("acme-v02.api.letsencrypt.org-directory", "b.example.app", 10);
      const certs = certExpiries(dir);
      expect(certs.map((c) => c.domain)).toEqual([
        "a.example.app",
        "b.example.app",
      ]);
      expect(certs[0]!.issuer).toBe(
        "acme-staging-v02.api.letsencrypt.org-directory",
      );
      const days = (iso: string) =>
        Math.round((Date.parse(iso) - Date.now()) / 86_400_000);
      expect(days(certs[1]!.notAfter)).toBe(10);
      expect(certExpiries(join(dir, "nope"))).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------

class FakeDocker extends DockerClient {
  public calls: string[] = [];
  public containers = new Map<string, ContainerSpec>();
  public stopped = new Set<string>();
  public networks = new Map<string, NetworkSpec>();

  override async ensureNetwork(spec: NetworkSpec): Promise<void> {
    this.calls.push(`network ${spec.name}`);
    this.networks.set(spec.name, spec);
  }
  override async removeNetwork(name: string): Promise<void> {
    if (this.networks.delete(name)) this.calls.push(`rm-network ${name}`);
  }
  override async adoptable(
    name: string,
    spec: ContainerSpec,
  ): Promise<string | undefined> {
    const have = this.containers.get(name);
    if (!have || this.stopped.has(name)) return "not running";
    return JSON.stringify(DockerClient.createBody(have)) ===
      JSON.stringify(DockerClient.createBody(spec))
      ? undefined
      : "spec changed";
  }
  override async create(name: string, spec: ContainerSpec): Promise<void> {
    this.calls.push(`create ${name}`);
    this.containers.set(name, spec);
    this.stopped.delete(name);
  }
  override async removeContainer(name: string): Promise<void> {
    if (this.containers.delete(name)) this.calls.push(`rm ${name}`);
  }
  override async running(name: string): Promise<boolean> {
    return this.containers.has(name) && !this.stopped.has(name);
  }
  override async request(method: string, path: string): Promise<Response> {
    this.calls.push(`${method} ${path}`);
    const started = path.match(/^\/containers\/(.+)\/start$/);
    if (started) this.stopped.delete(started[1]!);
    return new Response("");
  }
}

class FakeHost extends HostCommands {
  public runs: Array<{ cmd: string; stdin?: string }> = [];
  public tools = new Set(["nft", "ufw"]);
  public nftFails = false;
  public table?: string;
  override installed(name: string): boolean {
    return this.tools.has(name);
  }
  override async run(cmd: string[], stdin?: string) {
    this.runs.push({ cmd: cmd.join(" "), ...(stdin ? { stdin } : {}) });
    const table = stdin?.includes("table inet bay_frontdoor {");
    if (cmd[0] === "nft" && cmd[1] === "-f") {
      if (this.nftFails && table)
        return { code: 1, output: "Error: Could not process rule" };
      this.table = table ? stdin : undefined;
    }
    if (cmd.join(" ") === "nft list table inet bay_frontdoor")
      return this.table
        ? { code: 0, output: this.table }
        : { code: 1, output: "No such file or directory" };
    return { code: 0, output: "" };
  }
}

class FakeProxy extends AppProxy {
  public listeners = new Set<string>();
  override listen(hostname: string, port: number): void {
    this.listeners.add(`${hostname}:${port}`);
  }
  override async unlisten(hostname: string, port: number): Promise<void> {
    this.listeners.delete(`${hostname}:${port}`);
  }
}

class TestIngress extends IngressSupervisor {
  public reloads: string[] = [];
  override async ready() {
    return { ready: true, connections: 4 };
  }
  protected override async reloadCaddy(text: string): Promise<void> {
    this.reloads.push(text);
  }
}

const app = (name: string, domains: string[]): AppRecord =>
  ({
    name,
    env: "production",
    domains,
    release: "r1",
    port: 3000,
    runtime: "node",
    static: false,
  }) as AppRecord;

describe("IngressSupervisor", () => {
  let dir: string;
  let alepha: Alepha;
  let ingress: TestIngress;
  let docker: FakeDocker;
  let host: FakeHost;
  let proxy: FakeProxy;
  let config: ConfigStore;

  const set = async (ingressConfig: Record<string, unknown>) => {
    writeFileSync(
      join(dir, "config.json"),
      JSON.stringify({
        apps: {
          enabled: true,
          dataDir: join(dir, "data"),
          ingress: ingressConfig,
        },
      }),
    );
    await config.load(join(dir, "config.json"));
    await ingress.reconcile();
  };

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "bay-ingress-"));
    alepha = Alepha.create()
      .with({ provide: AppProxy, use: FakeProxy })
      .with({ provide: HostCommands, use: FakeHost })
      .with({ provide: IngressSupervisor, use: TestIngress });
    config = alepha.inject(ConfigStore);
    config.platform = "linux";
    await alepha.inject(StateStore).load(join(dir, "state.json"));
    docker = new FakeDocker("/nonexistent.sock");
    alepha.inject(AppSupervisor).use(join(dir, "data"), docker);
    ingress = alepha.inject(IngressSupervisor) as TestIngress;
    host = alepha.inject(HostCommands) as FakeHost;
    proxy = alepha.inject(AppProxy) as FakeProxy;
    ingress.use(join(dir, "data"));
  });

  afterEach(() => {
    const tokens = join(dir, "data", "ingress", "cloudflared");
    if (existsSync(tokens)) chmodSync(tokens, 0o700);
    rmSync(dir, { recursive: true, force: true });
  });

  it("shares the front door while the Bay it replaces still serves", async () => {
    const daemon = alepha.inject(BayDaemon);
    const parts: DaemonPart[] = (daemon as unknown as { parts: DaemonPart[] })
      .parts;
    writeFileSync(
      join(dir, "config.json"),
      JSON.stringify({
        apps: {
          enabled: true,
          dataDir: join(dir, "data"),
          ingress: {
            mode: "cloudflare",
            cloudflare: { tunnelToken: "t", replicas: 2 },
          },
        },
      }),
    );
    await alepha.start();
    await config.load(join(dir, "config.json"));
    const part = parts.find((it) => it.name === "front-door")!;
    const paths = {} as BayPathSet;
    expect(part.overlap).toBe(true);

    // An ordinary start leaves it to the first pass, after the firewall.
    await part.start({ paths });
    expect([...proxy.listeners]).toEqual([]);

    await part.start({ paths, takingOver: true });
    expect([...proxy.listeners]).toEqual([
      `${FRONT_DOOR.gateway}:${FRONT_DOOR_PORT}`,
    ]);
    expect(alepha.inject(TrustedPeers).has(replicaAddress(1))).toBe(true);
    // Nothing else: the rest is still the predecessor's.
    expect(docker.calls).toEqual([]);
    expect(host.runs).toEqual([]);
  });

  it("cloudflare: the table before any replica, ufw, the listener, two replicas, their peers trusted", async () => {
    await set({
      mode: "cloudflare",
      cloudflare: { tunnelToken: "eyJ-secret" },
    });
    const nft = host.runs.findIndex(
      (r) =>
        r.cmd === "nft -f -" && r.stdin?.includes("table inet bay_frontdoor {"),
    );
    expect(nft).toBeGreaterThanOrEqual(0);
    expect(
      host.runs.some((r) =>
        r.cmd.startsWith(
          "ufw allow in on bay-cfd0 to 10.254.254.1 port 7880 proto tcp",
        ),
      ),
    ).toBe(true);
    expect(docker.calls).toContain("network bay-frontdoor");
    expect(docker.calls.filter((c) => c.startsWith("create"))).toEqual([
      `create ${DockerClient.containerName(replicaKey(1))}`,
      `create ${DockerClient.containerName(replicaKey(2))}`,
    ]);
    expect(
      proxy.listeners.has(`${FRONT_DOOR.gateway}:${FRONT_DOOR_PORT}`),
    ).toBe(true);
    expect(alepha.inject(TrustedPeers).list()).toEqual([
      "10.254.254.2",
      "10.254.254.3",
    ]);
    const token = join(dir, "data", "ingress", "cloudflared", "token");
    expect(readFileSync(token, "utf8")).toBe("eyJ-secret");
    expect(statSync(token).mode & 0o777).toBe(0o400);
    expect(statSync(join(dir, "data", "ingress")).mode & 0o777).toBe(0o700);
    const state = alepha.inject(StateStore).current.ingress as any;
    expect(state).toMatchObject({ mode: "cloudflare", ok: true });
    expect(state.replicas).toHaveLength(2);
    expect(JSON.stringify(state)).not.toContain("eyJ-secret");

    // Same config again: the replicas are adopted, not recreated.
    docker.calls = [];
    await ingress.reconcile();
    expect(docker.calls.filter((c) => c.startsWith("create"))).toEqual([]);

    // A rotated token recreates them; a replica that stopped is started.
    await set({
      mode: "cloudflare",
      cloudflare: { tunnelToken: "eyJ-rotated" },
    });
    expect(docker.calls.filter((c) => c.startsWith("create"))).toHaveLength(2);
    docker.stopped.add(DockerClient.containerName(replicaKey(2)));
    await ingress.check();
    expect(docker.calls).toContain(
      `POST /containers/${DockerClient.containerName(replicaKey(2))}/start`,
    );

    // A flushed ruleset is put back before anything starts again...
    host.table = undefined;
    await ingress.check();
    expect(String(host.table)).toContain("table inet bay_frontdoor {");
    // ...and when it cannot be, the replicas stop.
    host.table = undefined;
    host.nftFails = true;
    docker.calls = [];
    await ingress.check();
    expect(docker.calls).toEqual([
      `POST /containers/${DockerClient.containerName(replicaKey(1))}/stop`,
      `POST /containers/${DockerClient.containerName(replicaKey(2))}/stop`,
    ]);
    expect(alepha.inject(StateStore).current.ingress).toMatchObject({
      ok: false,
    });
  });

  it("cloudflare: runs no replica when the table cannot be applied, and says so", async () => {
    host.nftFails = true;
    await set({
      mode: "cloudflare",
      cloudflare: { tunnelToken: "eyJ-secret" },
    });
    expect(docker.calls.filter((c) => c.startsWith("create"))).toEqual([]);
    expect(alepha.inject(StateStore).current.ingress).toMatchObject({
      mode: "cloudflare",
      ok: false,
      error: "nft: Error: Could not process rule",
    });
  });

  it("cloudflare: refuses with no token, naming where it comes from", async () => {
    await set({ mode: "cloudflare" });
    expect((alepha.inject(StateStore).current.ingress as any).error).toContain(
      "lore machine ingress set",
    );
  });

  it("caddy: a site per app domain, reloaded without a restart, restarted on a new port", async () => {
    const store = alepha.inject(AppStore);
    await store.upsert(app("crm", ["crm.example.app"]));
    await set({ mode: "caddy", caddy: { acmeEmail: "ops@example.app" } });
    expect(docker.calls.filter((c) => c.startsWith("create"))).toEqual([
      `create ${DockerClient.containerName(CADDY_KEY)}`,
    ]);
    const file = join(caddyDirs(join(dir, "data")).config, "Caddyfile");
    expect(readFileSync(file, "utf8")).toContain("crm.example.app {");
    expect(alepha.inject(TrustedPeers).list()).toEqual(["127.0.0.1", "::1"]);

    docker.calls = [];
    await store.upsert(app("shop", ["shop.example.app"]));
    await ingress.reconcile();
    expect(docker.calls.filter((c) => c.startsWith("create"))).toEqual([]);
    expect(ingress.reloads.at(-1)).toContain(
      "crm.example.app, shop.example.app {",
    );

    await set({
      mode: "caddy",
      caddy: { acmeEmail: "ops@example.app", httpsPort: 8443 },
    });
    expect(docker.calls.filter((c) => c.startsWith("create"))).toEqual([
      `create ${DockerClient.containerName(CADDY_KEY)}`,
    ]);
  });

  it("switching mode tears the previous one down, and none removes everything", async () => {
    await set({
      mode: "cloudflare",
      cloudflare: { tunnelToken: "eyJ-secret" },
    });
    await set({ mode: "caddy" });
    expect(
      docker.containers.has(DockerClient.containerName(replicaKey(1))),
    ).toBe(false);
    expect(proxy.listeners.size).toBe(0);
    expect(
      host.runs.some((r) =>
        r.cmd.startsWith("ufw delete allow in on bay-cfd0"),
      ),
    ).toBe(true);
    expect(existsSync(join(dir, "data", "ingress", "cloudflared"))).toBe(false);
    expect(docker.calls).toContain("rm-network bay-frontdoor");
    expect(docker.containers.has(DockerClient.containerName(CADDY_KEY))).toBe(
      true,
    );

    await set({ mode: "none" });
    expect(docker.containers.size).toBe(0);
    expect(alepha.inject(TrustedPeers).size).toBe(0);
    expect(alepha.inject(StateStore).current.ingress).toMatchObject({
      mode: "none",
      ok: true,
    });
  });
});
