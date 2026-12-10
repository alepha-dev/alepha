import {
  CredentialSealService,
  HostCommandTransport,
  HostController,
  HostInventoryService,
  HostService,
} from "@lore/core/api";
import { type Host, type HostServerFrame, hosts } from "@lore/core/schemas";
import { createTestHost } from "@lore/core/testing/hosts";
import {
  CloudflareProbeService,
  FrontDoorProber,
  type FrontDoorReach,
  HostFrontDoorController,
  HostFrontDoorService,
  HostFrontDoorSync,
  LoreShipApi,
} from "@lore/ship/api";
import { appInstances, frontDoorDnsRecords } from "@lore/ship/schemas";
import {
  DeployTestEntities,
  MemoryCloudflareProbeService,
} from "@lore/ship/testing";
import { Alepha } from "alepha";
import { AlephaApiUsers, users } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

/**
 * A host's front door in Lore (#E200, #Q4859), on a scripted Cloudflare API:
 * turning it on creates the tunnel and sends its token in its own frame,
 * turning it off or deleting the host removes the DNS records Lore wrote and
 * the tunnel, and a rotation cuts the old connectors once the machine holds
 * the new token.
 */
class RecordingTransport extends HostCommandTransport {
  public readonly pushed: HostServerFrame[] = [];

  override async push(_host: Host, frame: HostServerFrame): Promise<boolean> {
    this.pushed.push(frame);
    return true;
  }
}

/**
 * Lore's requests through Cloudflare, answered by script, by URL prefix.
 */
class ScriptedProber extends FrontDoorProber {
  public readonly asked: string[] = [];
  public readonly answers = new Map<string, number>();
  /**
   * Prefixes whose answer does not carry Bay's mark: the tunnel's own 404,
   * or the machine reached directly.
   */
  public readonly unmarked = new Set<string>();
  public fallback = 200;

  override async reach(url: string): Promise<FrontDoorReach> {
    this.asked.push(url);
    const viaBay = ![...this.unmarked].some((prefix) => url.startsWith(prefix));
    for (const [prefix, status] of this.answers) {
      if (url.startsWith(prefix)) {
        return { status, viaBay };
      }
    }
    return { status: this.fallback, viaBay };
  }
}

class Repos {
  hosts = $repository(hosts);
  records = $repository(frontDoorDnsRecords);
  instances = $repository(appInstances);
  users = $repository(users);
}

const ACCOUNT = "0123456789abcdef0123456789abcdef";
const API_TOKEN = `cfut_${"a1B2c3D4e5".repeat(4)}0123abcd`;
const TUNNEL = "6ff42ae2-765d-4adf-8112-31c55c1551ef";
const TUNNEL_TOKEN = "eyJhIjoiYWNjb3VudCIsInQiOiJ0dW5uZWwiLCJzIjoic2VjcmV0In0=";

interface TestContext {
  alepha: Alepha;
  cf: MemoryCloudflareProbeService;
  transport: RecordingTransport;
  repos: Repos;
  frontDoors: HostFrontDoorService;
  api: HostFrontDoorController;
  hostApi: HostController;
  owner: UserAccountToken;
  bay: Host;
  cloudflareId: string;
}

const setup = async (): Promise<TestContext> => {
  const alepha = Alepha.create({
    env: {
      LOG_LEVEL: "error",
      DATABASE_URL: ":memory:",
      APP_SECRET: "host-front-door-spec-secret",
    },
  });
  // Substituted BEFORE the modules that register the real ones.
  alepha.with({ provide: HostCommandTransport, use: RecordingTransport });
  alepha.with({ provide: FrontDoorProber, use: ScriptedProber });
  alepha.with({
    provide: CloudflareProbeService,
    use: MemoryCloudflareProbeService,
  });
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(LoreShipApi);

  const entities = alepha.inject(DeployTestEntities);
  const repos = alepha.inject(Repos);
  await alepha.start();

  const user = await entities.users.create({});
  const owner: UserAccountToken = { id: user.id, roles: ["user"] };
  const bay = await createTestHost(alepha, owner, { slug: "home-1" });
  const cloudflare = await createTestHost(
    alepha,
    owner,
    {
      type: "cloudflare",
      slug: "cf",
      accountId: ACCOUNT,
      token: API_TOKEN,
    } as never,
    { projectId: bay.projectId },
  );
  const cf = alepha.inject(MemoryCloudflareProbeService);
  cf.reset();

  return {
    alepha,
    cf,
    transport: alepha.inject(RecordingTransport),
    repos,
    frontDoors: alepha.inject(HostFrontDoorService),
    api: alepha.inject(HostFrontDoorController),
    hostApi: alepha.inject(HostController),
    owner,
    bay: await repos.hosts.getById(bay.id),
    cloudflareId: cloudflare.id,
  };
};

/**
 * The machine's inventory, saying whether it can run a front door.
 */
const report = async (
  ctx: TestContext,
  frontDoor: {
    supported: boolean;
    unsupported?: string;
    tunnelId?: string;
    connections?: number;
  },
  domains: string[] = [],
) => {
  const now = new Date(
    ctx.alepha.inject(DateTimeProvider).nowMillis(),
  ).toISOString();
  await ctx.alepha.inject(HostInventoryService).record(ctx.bay, {
    type: "inventory",
    at: now,
    host: { bayVersion: "0.50.0", frontDoor },
    apps: domains.length
      ? [
          {
            app: "shop",
            env: "production",
            running: true,
            backups: false,
            problems: [],
            domains,
          },
        ]
      : [],
  });
};

/**
 * Cloudflare's answers to a tunnel's creation.
 */
const scriptTunnel = (ctx: TestContext, token = TUNNEL_TOKEN) =>
  ctx.cf
    .reply("POST", "/cfd_tunnel", { result: { id: TUNNEL } })
    .reply("GET", `/cfd_tunnel/${TUNNEL}/token`, { data: token });

const enable = (ctx: TestContext) =>
  ctx.api.enableHostFrontDoor(
    {
      params: { hostId: ctx.bay.id },
      body: { cloudflareHostId: ctx.cloudflareId },
    },
    { user: ctx.owner },
  );

const calls = (ctx: TestContext) =>
  ctx.cf.requests.map((it) => `${it.method} ${it.path}`);

describe("a host's front door", () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await setup();
  });

  afterEach(async () => {
    await ctx.alepha.stop();
  });

  it("is refused until the machine reports it can run one, with its reason", async ({
    expect,
  }) => {
    await expect(enable(ctx)).rejects.toThrow(/has not reported/);
    await report(ctx, {
      supported: false,
      unsupported: "the nft binary is missing: install nftables",
    });
    await expect(enable(ctx)).rejects.toThrow(/nft binary is missing/);
    expect(ctx.cf.requests).toEqual([]);
  });

  it("creates a remotely-managed tunnel and sends its token in its own frame, never in the config", async ({
    expect,
  }) => {
    await report(ctx, { supported: true });
    scriptTunnel(ctx);

    const answered = await enable(ctx);

    expect(answered).toMatchObject({
      frontDoor: "cloudflare",
      tunnelId: TUNNEL,
    });
    expect(JSON.stringify(answered)).not.toContain(TUNNEL_TOKEN);
    const created = ctx.cf.requests.find((it) => it.method === "POST");
    expect(created?.path).toBe(`/accounts/${ACCOUNT}/cfd_tunnel`);
    expect(created?.body).toMatchObject({
      config_src: "cloudflare",
      name: expect.stringContaining("home-1"),
    });
    // The ingress exists from the start, answering 404 to everything.
    const ingress = ctx.cf.requests.find((it) => it.method === "PUT");
    expect(ingress?.body).toEqual({
      config: { ingress: [{ service: "http_status:404" }] },
    });

    // Sealed at rest.
    const row = await ctx.repos.hosts.getById(ctx.bay.id);
    expect(row.tunnelToken).toBeTruthy();
    expect(row.tunnelToken).not.toContain(TUNNEL_TOKEN);
    expect(
      await ctx.alepha
        .inject(CredentialSealService)
        .open(row.tunnelToken!, CredentialSealService.TUNNEL_PURPOSE),
    ).toBe(TUNNEL_TOKEN);

    // `config` first, naming the tunnel and no secret, then the token.
    const [config, token] = ctx.transport.pushed;
    expect(config).toMatchObject({
      type: "config",
      frontDoor: {
        mode: "cloudflare",
        tunnelId: TUNNEL,
        publicListeners: "open",
      },
    });
    expect(JSON.stringify(config)).not.toContain(TUNNEL_TOKEN);
    expect(token).toMatchObject({
      type: "frontdoor-token",
      tunnelId: TUNNEL,
      token: TUNNEL_TOKEN,
    });
  });

  it("asks Cloudflare for one Tunnel Health Alert per account, by email to the instance's admins", async ({
    expect,
  }) => {
    await ctx.repos.users.create({
      email: "ops@example.app",
      roles: ["admin"],
    } as never);
    await report(ctx, { supported: true });
    scriptTunnel(ctx);
    ctx.cf
      .reply("GET", "/alerting/v3/policies", { data: [] })
      .reply("POST", "/alerting/v3/policies", { result: { id: "pol-1" } });

    await enable(ctx);

    const created = ctx.cf.requests.find(
      (it) => it.method === "POST" && it.path.endsWith("/alerting/v3/policies"),
    );
    expect(created?.path).toBe(`/accounts/${ACCOUNT}/alerting/v3/policies`);
    expect(created?.body).toMatchObject({
      name: "Lore: Cloudflare Tunnel health",
      alert_type: "tunnel_health_event",
      enabled: true,
      mechanisms: { email: [{ id: "ops@example.app" }] },
    });

    // The account has it now: a second front door adds none.
    ctx.cf.requests.length = 0;
    ctx.cf.reply("GET", "/alerting/v3/policies", {
      data: [
        {
          id: "pol-1",
          name: "Lore: Cloudflare Tunnel health",
          alert_type: "tunnel_health_event",
        },
      ],
    });
    const host = await ctx.repos.hosts.getById(ctx.bay.id);
    await ctx.frontDoors.ensureHealthAlert(host);
    expect(calls(ctx)).toEqual([
      `GET /accounts/${ACCOUNT}/alerting/v3/policies`,
    ]);
  });

  it("keeps the front door on when the token may not create the alert, and says why", async ({
    expect,
  }) => {
    await ctx.repos.users.create({
      email: "ops@example.app",
      roles: ["admin"],
    } as never);
    await report(ctx, { supported: true });
    scriptTunnel(ctx);
    ctx.cf.refuse("/alerting/v3/policies");

    const answered = await enable(ctx);

    expect(answered).toMatchObject({ frontDoor: "cloudflare" });
    const row = await ctx.repos.hosts.getById(ctx.bay.id);
    expect(row.frontDoorError).toMatch(/notification polic/);
  });

  it("says the front door on every welcome, none included, and the token after it", async ({
    expect,
  }) => {
    const service = ctx.alepha.inject(HostService);
    expect(service.welcomeFrame(ctx.bay, "welcome").frontDoor).toEqual({
      mode: "none",
    });
    expect(await service.frontDoorTokenFrame(ctx.bay)).toBeUndefined();

    await report(ctx, { supported: true });
    scriptTunnel(ctx);
    await enable(ctx);
    const row = await ctx.repos.hosts.getById(ctx.bay.id);
    expect(await service.frontDoorTokenFrame(row)).toMatchObject({
      token: TUNNEL_TOKEN,
    });
  });

  it("deletes a tunnel it could not finish setting up, and shows Cloudflare's words", async ({
    expect,
  }) => {
    await report(ctx, { supported: true });
    ctx.cf
      .reply("POST", "/cfd_tunnel", { result: { id: TUNNEL } })
      .reply("GET", `/cfd_tunnel/${TUNNEL}/token`, {
        ok: false,
        status: 403,
        errors: [10_000],
      });

    await expect(enable(ctx)).rejects.toThrow(
      /read the tunnel token: Cloudflare answered 403/,
    );

    expect(calls(ctx)).toContain(
      `DELETE /accounts/${ACCOUNT}/cfd_tunnel/${TUNNEL}`,
    );
    const row = await ctx.repos.hosts.getById(ctx.bay.id);
    expect(row.frontDoor).toBe("none");
    expect(row.frontDoorError).toMatch(/403/);
    expect(ctx.transport.pushed).toEqual([]);
  });

  it("rotates the secret, and cuts the old connectors only once the machine holds the new token", async ({
    expect,
  }) => {
    await report(ctx, { supported: true });
    scriptTunnel(ctx);
    await enable(ctx);
    ctx.cf.requests.length = 0;
    ctx.transport.pushed.length = 0;
    ctx.cf
      .reply("GET", `/cfd_tunnel/${TUNNEL}/connections`, {
        data: [{ id: "old-1" }, { id: "old-2" }],
      })
      .reply("GET", `/cfd_tunnel/${TUNNEL}/token`, { data: "new-token" });

    await ctx.api.rotateHostFrontDoor(
      { params: { hostId: ctx.bay.id } },
      { user: ctx.owner },
    );

    const patch = ctx.cf.requests.find((it) => it.method === "PATCH");
    expect(patch?.path).toBe(`/accounts/${ACCOUNT}/cfd_tunnel/${TUNNEL}`);
    expect(
      (patch!.body as { tunnel_secret: string }).tunnel_secret,
    ).toHaveLength(44);
    expect(ctx.transport.pushed).toEqual([
      expect.objectContaining({ type: "frontdoor-token", token: "new-token" }),
    ]);
    // Nothing is cut before the machine answers: its replicas still run
    // on the old token.
    expect(calls(ctx).some((it) => it.startsWith("DELETE"))).toBe(false);
    let row = await ctx.repos.hosts.getById(ctx.bay.id);
    expect(row.tunnelStaleConnectors).toEqual(["old-1", "old-2"]);

    await ctx.frontDoors.cutStaleConnectors(row);

    expect(calls(ctx).filter((it) => it.startsWith("DELETE"))).toEqual([
      `DELETE /accounts/${ACCOUNT}/cfd_tunnel/${TUNNEL}/connections?client_id=old-1`,
      `DELETE /accounts/${ACCOUNT}/cfd_tunnel/${TUNNEL}/connections?client_id=old-2`,
    ]);
    row = await ctx.repos.hosts.getById(ctx.bay.id);
    expect(row.tunnelStaleConnectors ?? []).toEqual([]);
  });

  it("turns off: tells the machine, removes only the records it wrote, puts back the one it replaced, then the tunnel", async ({
    expect,
  }) => {
    await report(ctx, { supported: true });
    scriptTunnel(ctx);
    await enable(ctx);
    await ctx.repos.records.create({
      hostId: ctx.bay.id,
      hostname: "app.example.app",
      zoneId: "zone-1",
      recordId: "rec-1",
      previous: {
        records: [{ type: "A", content: "203.0.113.10", proxied: false }],
      },
    });
    ctx.cf.reply("POST", "/dns_records", { result: { id: "rec-restored" } });
    ctx.cf.requests.length = 0;
    ctx.transport.pushed.length = 0;

    const answered = await ctx.api.disableHostFrontDoor(
      { params: { hostId: ctx.bay.id } },
      { user: ctx.owner },
    );

    expect(answered.frontDoor).toBe("none");
    expect(ctx.transport.pushed).toEqual([
      expect.objectContaining({ type: "config", frontDoor: { mode: "none" } }),
    ]);
    expect(calls(ctx).filter((it) => !it.startsWith("GET"))).toEqual([
      "DELETE /zones/zone-1/dns_records/rec-1",
      "POST /zones/zone-1/dns_records",
      `DELETE /accounts/${ACCOUNT}/cfd_tunnel/${TUNNEL}/connections`,
      `DELETE /accounts/${ACCOUNT}/cfd_tunnel/${TUNNEL}`,
    ]);
    expect(ctx.cf.requests.find((it) => it.method === "POST")?.body).toEqual({
      type: "A",
      name: "app.example.app",
      content: "203.0.113.10",
      proxied: false,
    });
    expect(await ctx.repos.records.findMany({})).toEqual([]);
    const row = await ctx.repos.hosts.getById(ctx.bay.id);
    expect(row).toMatchObject({ frontDoor: "none" });
    expect(row.tunnelToken ?? null).toBeNull();
    expect(row.tunnelId ?? null).toBeNull();
  });

  it("removes the tunnel before a front-door host is deleted, and keeps the Cloudflare host it works in", async ({
    expect,
  }) => {
    await report(ctx, { supported: true });
    scriptTunnel(ctx);
    await enable(ctx);

    await expect(
      ctx.hostApi.deleteHost(
        { params: { hostId: ctx.cloudflareId } },
        { user: ctx.owner },
      ),
    ).rejects.toThrow(/the front door of home-1/);

    ctx.cf.requests.length = 0;
    await ctx.hostApi.deleteHost(
      { params: { hostId: ctx.bay.id } },
      { user: ctx.owner },
    );
    expect(calls(ctx)).toContain(
      `DELETE /accounts/${ACCOUNT}/cfd_tunnel/${TUNNEL}`,
    );
    expect(await ctx.repos.hosts.findById(ctx.bay.id)).toBeUndefined();
  });

  it("keeps the host when Cloudflare refuses the teardown of a delete, in Cloudflare's words", async ({
    expect,
  }) => {
    await report(ctx, { supported: true });
    scriptTunnel(ctx);
    await enable(ctx);
    ctx.cf.reply("DELETE", `/cfd_tunnel/${TUNNEL}`, {
      ok: false,
      status: 403,
      errors: [10_000],
    });

    const refused = ctx.hostApi.deleteHost(
      { params: { hostId: ctx.bay.id } },
      { user: ctx.owner },
    );

    await expect(refused).rejects.toMatchObject({ status: 400 });
    const row = await ctx.repos.hosts.getById(ctx.bay.id);
    expect(row.frontDoorError).toBeTruthy();
  });

  it("tells the machine to run the tunnel again when turning off fails half way", async ({
    expect,
  }) => {
    await report(ctx, { supported: true });
    scriptTunnel(ctx);
    await enable(ctx);
    ctx.cf.reply("DELETE", `/cfd_tunnel/${TUNNEL}`, {
      ok: false,
      status: 403,
      errors: [10_000],
    });
    ctx.transport.pushed.length = 0;

    await expect(
      ctx.api.disableHostFrontDoor(
        { params: { hostId: ctx.bay.id } },
        { user: ctx.owner },
      ),
    ).rejects.toThrow();

    // Told none first, then cloudflare and its token again: the adopted
    // domains still point at the tunnel.
    expect(ctx.transport.pushed).toEqual([
      expect.objectContaining({ type: "config", frontDoor: { mode: "none" } }),
      expect.objectContaining({
        type: "config",
        frontDoor: expect.objectContaining({ mode: "cloudflare" }),
      }),
      expect.objectContaining({ type: "frontdoor-token" }),
    ]);
    expect((await ctx.repos.hosts.getById(ctx.bay.id)).frontDoor).toBe(
      "cloudflare",
    );
  });

  it("names a token frame by its token: the same token the same id, a rotation a new one", async ({
    expect,
  }) => {
    await report(ctx, { supported: true });
    scriptTunnel(ctx);
    await enable(ctx);
    const hostService = ctx.alepha.inject(HostService);
    const first = await hostService.frontDoorTokenFrameId(
      await ctx.repos.hosts.getById(ctx.bay.id),
    );
    expect(first).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(
      await hostService.frontDoorTokenFrameId(
        await ctx.repos.hosts.getById(ctx.bay.id),
      ),
    ).toBe(first);

    ctx.cf
      .reply("GET", `/cfd_tunnel/${TUNNEL}/connections`, { data: [] })
      .reply("GET", `/cfd_tunnel/${TUNNEL}/token`, { data: "new-token" });
    await ctx.api.rotateHostFrontDoor(
      { params: { hostId: ctx.bay.id } },
      { user: ctx.owner },
    );
    expect(
      await hostService.frontDoorTokenFrameId(
        await ctx.repos.hosts.getById(ctx.bay.id),
      ),
    ).not.toBe(first);
  });
});

describe("a front-door host's public ports", () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await setup();
    // The machine serves the copy Lore deployed and its test name.
    await report(ctx, { supported: true }, [
      "shop.example.app",
      "production-shop.203-0-113-10.sslip.io",
    ]);
    await ctx.repos.instances.create({
      projectId: ctx.bay.projectId,
      app: "shop",
      env: "production",
      hostId: ctx.bay.id,
      domains: ["shop.example.app"],
    });
    scriptTunnel(ctx);
    await enable(ctx);
    ctx.transport.pushed.length = 0;
  });

  afterEach(async () => {
    await ctx.alepha.stop();
  });

  const setPorts = (state: "open" | "closed") =>
    ctx.api.setHostPublicListeners(
      { params: { hostId: ctx.bay.id }, body: { state } },
      { user: ctx.owner },
    );

  const status = () =>
    ctx.api.getHostFrontDoor(
      { params: { hostId: ctx.bay.id } },
      { user: ctx.owner },
    );

  it("stays open on enable, and is not closed before the machine runs the tunnel", async ({
    expect,
  }) => {
    expect((await ctx.repos.hosts.getById(ctx.bay.id)).publicListeners).toBe(
      "open",
    );
    await expect(setPorts("closed")).rejects.toThrow(
      /not confirmed its tunnel/,
    );
    expect(ctx.transport.pushed).toEqual([]);
  });

  it("proposes closing once every domain Lore holds for the host is adopted, test names aside", async ({
    expect,
  }) => {
    await ctx.repos.hosts.updateById(ctx.bay.id, {
      tunnelTokenAckAt: new Date().toISOString(),
    });
    expect(await status()).toEqual({
      served: ["shop.example.app"],
      adopted: [],
      unadopted: ["shop.example.app"],
      unknown: [],
      closeProposed: false,
      replaced: [],
    });

    await ctx.repos.hosts.updateById(ctx.bay.id, {
      frontDoorDomains: ["shop.example.app"],
    });

    expect(await status()).toMatchObject({
      unadopted: [],
      closeProposed: true,
    });
  });

  it("reads the domains from Lore's intent: a partial inventory proposes nothing, a domain only the machine serves blocks the proposal", async ({
    expect,
  }) => {
    await ctx.repos.hosts.updateById(ctx.bay.id, {
      tunnelTokenAckAt: new Date().toISOString(),
    });
    // A machine that reports nothing (a reinstall) does not empty the list.
    await report(ctx, { supported: true }, []);
    expect(await status()).toMatchObject({
      served: ["shop.example.app"],
      closeProposed: false,
    });

    // A domain Bay serves from its own config, which Lore never saw: the
    // tunnel would not carry it, so closing would take it down.
    await report(ctx, { supported: true }, [
      "shop.example.app",
      "legacy.example.app",
    ]);
    await ctx.repos.hosts.updateById(ctx.bay.id, {
      frontDoorDomains: ["shop.example.app"],
    });
    expect(await status()).toMatchObject({
      unknown: ["legacy.example.app"],
      closeProposed: false,
    });
  });

  it("closes and reopens through config, and every welcome says the adopted domains", async ({
    expect,
  }) => {
    await ctx.repos.hosts.updateById(ctx.bay.id, {
      tunnelTokenAckAt: new Date().toISOString(),
      frontDoorDomains: ["shop.example.app"],
    });

    const closed = await setPorts("closed");

    expect(closed.publicListeners).toBe("closed");
    expect(ctx.transport.pushed).toEqual([
      expect.objectContaining({
        type: "config",
        frontDoor: {
          mode: "cloudflare",
          tunnelId: TUNNEL,
          publicListeners: "closed",
          domains: ["shop.example.app"],
        },
      }),
    ]);
    expect(await status()).toMatchObject({ closeProposed: false });

    await setPorts("open");
    expect(ctx.transport.pushed[1]).toMatchObject({
      frontDoor: { publicListeners: "open" },
    });
  });

  it("refuses to close the ports of a host with no front door", async ({
    expect,
  }) => {
    await ctx.api.disableHostFrontDoor(
      { params: { hostId: ctx.bay.id } },
      { user: ctx.owner },
    );
    await expect(setPorts("closed")).rejects.toThrow(/front door/);
  });
});

describe("a front door's ingress and DNS", () => {
  let ctx: TestContext;
  let sync: HostFrontDoorSync;

  const copy = (app: string, domains: string[]) =>
    ctx.repos.instances.create({
      projectId: ctx.bay.projectId,
      app,
      env: "production",
      hostId: ctx.bay.id,
      domains,
    });

  const ingresses = () =>
    ctx.cf.requests
      .filter(
        (it) => it.method === "PUT" && it.path.endsWith("/configurations"),
      )
      .map((it) =>
        (
          it.body as { config: { ingress: Array<{ hostname?: string }> } }
        ).config.ingress.map((rule) => rule.hostname ?? "404"),
      );

  const host = () => ctx.repos.hosts.getById(ctx.bay.id);

  beforeEach(async () => {
    ctx = await setup();
    sync = ctx.alepha.inject(HostFrontDoorSync);
    await report(ctx, { supported: true });
    scriptTunnel(ctx);
    await enable(ctx);
    ctx.cf.requests.length = 0;
    ctx.cf
      .reply("GET", "/zones", { data: [{ id: "zone-1", name: "example.app" }] })
      .reply("GET", "/zones/zone-1/dns_records", { data: [] })
      .reply("POST", "/zones/zone-1/dns_records", { result: { id: "rec-1" } });
  });

  afterEach(async () => {
    await ctx.alepha.stop();
  });

  it("routes each domain Lore holds to the front-door listener, then 404", async ({
    expect,
  }) => {
    await copy("shop", ["shop.example.app"]);
    await copy("blog", ["blog.example.app"]);

    await sync.sync(await host());

    const put = ctx.cf.requests.find((it) => it.method === "PUT");
    expect(put?.path).toBe(
      `/accounts/${ACCOUNT}/cfd_tunnel/${TUNNEL}/configurations`,
    );
    expect(put?.body).toEqual({
      config: {
        ingress: [
          { hostname: "blog.example.app", service: "http://10.254.254.1:7880" },
          { hostname: "shop.example.app", service: "http://10.254.254.1:7880" },
          { service: "http_status:404" },
        ],
      },
    });
  });

  it("follows every finished deploy on the host, and nothing else", async ({
    expect,
  }) => {
    await copy("shop", ["shop.example.app"]);
    const progressed = (status: string, kind: string) =>
      ctx.alepha.events.emit("host:command:progressed", {
        command: { id: crypto.randomUUID(), status, kind, hostId: ctx.bay.id },
      } as never);

    await progressed("running", "deploy");
    await progressed("done", "restart");
    expect(ingresses()).toEqual([]);

    await progressed("done", "stack-deploy");
    expect(ingresses()).toEqual([["shop.example.app", "404"]]);
  });

  it("drops a domain once Lore no longer holds it", async ({ expect }) => {
    const shop = await copy("shop", ["shop.example.app"]);
    await sync.sync(await host());
    await ctx.repos.instances.updateById(shop.id, { domains: [] });

    await sync.sync(await host());

    expect(ingresses().at(-1)).toEqual(["404"]);
  });

  it("never shrinks the ingress for a partial inventory, nor routes a domain only the machine serves", async ({
    expect,
  }) => {
    await copy("shop", ["shop.example.app"]);
    // A reinstalled machine reports nothing, then a domain from its own
    // config that Lore never saw.
    await report(ctx, { supported: true }, []);
    await sync.sync(await host());
    await report(ctx, { supported: true }, ["legacy.example.app"]);
    await sync.sync(await host());

    expect(ingresses()).toEqual([
      ["shop.example.app", "404"],
      ["shop.example.app", "404"],
    ]);
  });

  it("serializes two changes to one tunnel, and the last write carries both", async ({
    expect,
  }) => {
    await copy("shop", ["shop.example.app"]);
    const first = sync.sync(await host());
    await copy("blog", ["blog.example.app"]);
    const second = sync.sync(await host());
    await Promise.all([first, second]);

    expect(ingresses().at(-1)).toEqual([
      "blog.example.app",
      "shop.example.app",
      "404",
    ]);
  });

  it("writes no CNAME while the tunnel has no connected replica, then an owned and commented one", async ({
    expect,
  }) => {
    await copy("shop", ["shop.example.app"]);
    await ctx.repos.hosts.updateById(ctx.bay.id, {
      frontDoorDomains: ["shop.example.app"],
    });

    await sync.sync(await host());
    expect(ctx.cf.requests.some((it) => it.path.includes("dns_records"))).toBe(
      false,
    );

    await report(ctx, { supported: true, tunnelId: TUNNEL, connections: 2 });
    await sync.sync(await host());

    const created = ctx.cf.requests.find(
      (it) => it.method === "POST" && it.path.endsWith("/dns_records"),
    );
    expect(created?.body).toEqual({
      type: "CNAME",
      name: "shop.example.app",
      content: `${TUNNEL}.cfargotunnel.com`,
      proxied: true,
      comment: "managed by Lore, host home-1",
    });
    expect(await ctx.repos.records.findMany({})).toEqual([
      expect.objectContaining({
        hostname: "shop.example.app",
        zoneId: "zone-1",
        recordId: "rec-1",
      }),
    ]);
  });

  it("never touches a record Lore does not own, and says so on the host", async ({
    expect,
  }) => {
    await copy("shop", ["shop.example.app"]);
    await ctx.repos.hosts.updateById(ctx.bay.id, {
      frontDoorDomains: ["shop.example.app"],
    });
    await report(ctx, { supported: true, tunnelId: TUNNEL, connections: 1 });
    ctx.cf.reply("GET", "/zones/zone-1/dns_records", {
      data: [
        {
          id: "theirs",
          type: "A",
          name: "shop.example.app",
          content: "203.0.113.10",
        },
      ],
    });

    await expect(sync.sync(await host())).rejects.toThrow(
      /A record Lore does not own/,
    );

    expect(
      ctx.cf.requests.some(
        (it) => it.method !== "GET" && it.path.includes("dns_records"),
      ),
    ).toBe(false);
    expect((await host()).frontDoorError).toMatch(/does not own/);
  });

  it("names a domain whose zone is not in the account", async ({ expect }) => {
    await copy("shop", ["shop.elsewhere.example"]);
    await ctx.repos.hosts.updateById(ctx.bay.id, {
      frontDoorDomains: ["shop.elsewhere.example"],
    });
    await report(ctx, { supported: true, tunnelId: TUNNEL, connections: 1 });
    ctx.cf.reply("GET", "/zones", { data: [] });

    await expect(sync.sync(await host())).rejects.toThrow(
      /shop\.elsewhere\.example is in no zone of this Cloudflare account/,
    );
  });
});

describe("adopting a live domain into the tunnel", () => {
  let ctx: TestContext;
  let sync: HostFrontDoorSync;
  let prober: ScriptedProber;

  const host = () => ctx.repos.hosts.getById(ctx.bay.id);
  const adopt = () =>
    ctx.api.adoptHostFrontDoorDomain(
      {
        params: { hostId: ctx.bay.id },
        body: { hostname: "Shop.example.app" },
      },
      { user: ctx.owner },
    );
  const writes = () =>
    ctx.cf.requests
      .filter((it) => it.method !== "GET")
      // The DNS permission check's no-op writes (canEditDns).
      .filter((it) => it.method !== "PATCH")
      .filter(
        (it) => (it.body as { type?: string } | undefined)?.type !== "TXT",
      )
      .map(
        (it) => `${it.method} ${it.path.replace(`/accounts/${ACCOUNT}`, "")}`,
      );

  beforeEach(async () => {
    ctx = await setup();
    sync = ctx.alepha.inject(HostFrontDoorSync);
    prober = ctx.alepha.inject(ScriptedProber);
    await report(ctx, { supported: true });
    scriptTunnel(ctx);
    await enable(ctx);
    await ctx.repos.instances.create({
      projectId: ctx.bay.projectId,
      app: "shop",
      env: "production",
      hostId: ctx.bay.id,
      domains: ["shop.example.app"],
    });
    await report(ctx, { supported: true, tunnelId: TUNNEL, connections: 2 });
    ctx.cf
      .reply("GET", "/zones", { data: [{ id: "zone-1", name: "example.app" }] })
      .reply("GET", "/zones/zone-1/dns_records", {
        data: [
          {
            id: "a-1",
            type: "A",
            name: "shop.example.app",
            content: "203.0.113.10",
            proxied: false,
            ttl: 300,
          },
        ],
      })
      .reply("GET", "/workers/domains", { data: [] })
      .reply("POST", "/zones/zone-1/dns_records", {
        result: { id: "cname-1" },
      });
    ctx.cf.requests.length = 0;
    ctx.transport.pushed.length = 0;
  });

  afterEach(async () => {
    await ctx.alepha.stop();
  });

  it("probes through the tunnel first, then records the A record and writes its own CNAME", async ({
    expect,
  }) => {
    const adopted = await adopt();

    expect(adopted.frontDoorDomains).toEqual(["shop.example.app"]);
    // The probe: a throwaway name routed to the listener with the real Host.
    const probeIngress = ctx.cf.requests.find(
      (it) =>
        it.method === "PUT" &&
        JSON.stringify(it.body).includes("httpHostHeader"),
    );
    expect(JSON.stringify(probeIngress?.body)).toContain(
      '"originRequest":{"httpHostHeader":"shop.example.app"}',
    );
    expect(prober.asked[0]).toMatch(
      /^https:\/\/lore-probe-[0-9a-f]{8}\.example\.app\/$/,
    );
    expect(prober.asked[1]).toBe("https://shop.example.app/");
    expect(writes()).toEqual([
      `PUT /cfd_tunnel/${TUNNEL}/configurations`,
      "POST /zones/zone-1/dns_records",
      "DELETE /zones/zone-1/dns_records/cname-1",
      `PUT /cfd_tunnel/${TUNNEL}/configurations`,
      "DELETE /zones/zone-1/dns_records/a-1",
      "POST /zones/zone-1/dns_records",
    ]);
    expect(ctx.cf.requests.at(-1)?.body).toMatchObject({
      type: "CNAME",
      name: "shop.example.app",
      content: `${TUNNEL}.cfargotunnel.com`,
      proxied: true,
      comment: "managed by Lore, host home-1",
    });
    expect(await ctx.repos.records.findMany({})).toEqual([
      expect.objectContaining({
        hostname: "shop.example.app",
        recordId: "cname-1",
        previous: {
          records: [
            { type: "A", content: "203.0.113.10", proxied: false, ttl: 300 },
          ],
        },
      }),
    ]);
    // The machine stops renewing the domain's certificate.
    expect(ctx.transport.pushed).toEqual([
      expect.objectContaining({
        type: "config",
        frontDoor: expect.objectContaining({ domains: ["shop.example.app"] }),
      }),
    ]);
  });

  it("moves only what a CNAME replaces: mail and TXT records stay", async ({
    expect,
  }) => {
    ctx.cf.reply("GET", "/zones/zone-1/dns_records", {
      data: [
        {
          id: "a-1",
          type: "A",
          name: "shop.example.app",
          content: "203.0.113.10",
          proxied: false,
          ttl: 300,
        },
        {
          id: "mx-1",
          type: "MX",
          name: "shop.example.app",
          content: "mail.example.app",
        },
        {
          id: "txt-1",
          type: "TXT",
          name: "shop.example.app",
          content: "v=spf1 -all",
        },
      ],
    });

    await adopt();

    expect(writes()).toContain("DELETE /zones/zone-1/dns_records/a-1");
    expect(writes()).not.toContain("DELETE /zones/zone-1/dns_records/mx-1");
    expect(writes()).not.toContain("DELETE /zones/zone-1/dns_records/txt-1");
    const [row] = await ctx.repos.records.findMany({});
    expect(row?.previous?.records.map((it) => it.type)).toEqual(["A"]);
  });

  it("refuses a 404 that does not come from an app behind the tunnel, touching no DNS", async ({
    expect,
  }) => {
    // The tunnel's catch-all, before the probe's route reached the replicas.
    prober.answers.set("https://lore-probe-", 404);
    prober.unmarked.add("https://lore-probe-");

    await expect(adopt()).rejects.toThrow(
      /404, not from an app behind the tunnel/,
    );
    expect(writes()).not.toContain("DELETE /zones/zone-1/dns_records/a-1");
    expect(await ctx.repos.records.findMany({})).toEqual([]);
  });

  it("puts the A record back when its CNAME is refused after the A was removed", async ({
    expect,
  }) => {
    const before = {
      data: [
        {
          id: "a-1",
          type: "A",
          name: "shop.example.app",
          content: "203.0.113.10",
          proxied: false,
          ttl: 300,
        },
      ],
    };
    ctx.cf
      .replyInTurn("GET", "/zones/zone-1/dns_records", before, before, {
        data: [],
      })
      .replyInTurn(
        "POST",
        "/zones/zone-1/dns_records",
        { result: { id: "probe-1" } },
        { ok: false, status: 400, errors: [81_053] },
        { result: { id: "a-2" } },
      );

    await expect(adopt()).rejects.toThrow();

    expect(writes().slice(-3)).toEqual([
      "DELETE /zones/zone-1/dns_records/a-1",
      "POST /zones/zone-1/dns_records",
      "POST /zones/zone-1/dns_records",
    ]);
    expect(ctx.cf.requests.at(-1)?.body).toMatchObject({
      type: "A",
      content: "203.0.113.10",
    });
    expect(await ctx.repos.records.findMany({})).toEqual([]);
  });

  it("keeps what to put back when putting it back fails too, and a later release does it once", async ({
    expect,
  }) => {
    prober.answers.set("https://shop.example.app/", 502);
    const before = {
      data: [
        {
          id: "a-1",
          type: "A",
          name: "shop.example.app",
          content: "203.0.113.10",
          proxied: false,
          ttl: 300,
        },
      ],
    };
    ctx.cf.replyInTurn("GET", "/zones/zone-1/dns_records", before, before, {
      data: [],
    });
    ctx.cf.replyInTurn(
      "POST",
      "/zones/zone-1/dns_records",
      { result: { id: "probe-1" } },
      { result: { id: "cname-1" } },
      { ok: false, status: 500, errors: [] },
    );

    await expect(adopt()).rejects.toThrow(/Lore kept them/);
    const [row] = await ctx.repos.records.findMany({});
    expect(row?.recordId).toBe("cname-1");

    // The retry finds the A already there (written by hand, say): it is
    // not written twice.
    ctx.cf.requests.length = 0;
    await ctx.frontDoors.restore(
      { accountId: ACCOUNT, token: API_TOKEN },
      row!,
    );
    expect(writes()).toEqual(["DELETE /zones/zone-1/dns_records/cname-1"]);
  });

  it("changes nothing when the app does not answer through the tunnel", async ({
    expect,
  }) => {
    prober.answers.set("https://lore-probe-", 530);

    await expect(adopt()).rejects.toThrow(
      /does not answer through the tunnel yet \(530\): its DNS was not touched/,
    );

    expect(writes()).not.toContain("DELETE /zones/zone-1/dns_records/a-1");
    expect(await ctx.repos.records.findMany({})).toEqual([]);
    expect((await host()).frontDoorDomains ?? []).toEqual([]);
    expect((await host()).frontDoorError).toMatch(/530/);
  });

  it("puts the A record back by itself when the domain does not answer once moved", async ({
    expect,
  }) => {
    prober.answers.set("https://shop.example.app/", 502);
    // The name's records as adopt reads them, then as restore does: the A
    // removed, only Lore's CNAME left.
    // (The first read is the DNS permission check's.)
    const before = {
      data: [
        {
          id: "a-1",
          type: "A",
          name: "shop.example.app",
          content: "203.0.113.10",
          proxied: false,
          ttl: 300,
        },
      ],
    };
    ctx.cf.replyInTurn("GET", "/zones/zone-1/dns_records", before, before, {
      data: [],
    });

    await expect(adopt()).rejects.toThrow(/previous records were put back/);

    expect(writes().slice(-3)).toEqual([
      "POST /zones/zone-1/dns_records",
      "DELETE /zones/zone-1/dns_records/cname-1",
      "POST /zones/zone-1/dns_records",
    ]);
    expect(ctx.cf.requests.at(-1)?.body).toEqual({
      type: "A",
      name: "shop.example.app",
      content: "203.0.113.10",
      proxied: false,
      ttl: 300,
    });
    expect(await ctx.repos.records.findMany({})).toEqual([]);
  });

  it("moves a Worker custom domain: the binding recorded, removed, and bound again on release", async ({
    expect,
  }) => {
    ctx.cf
      .reply("GET", "/zones/zone-1/dns_records", {
        data: [
          {
            id: "worker-rec",
            type: "AAAA",
            name: "shop.example.app",
            content: "100::",
            proxied: true,
          },
        ],
      })
      .reply("GET", "/workers/domains", {
        data: [
          {
            id: "wd-1",
            hostname: "shop.example.app",
            service: "lore",
            environment: "production",
            zone_id: "zone-1",
          },
        ],
      });

    await adopt();

    expect(writes()).toContain("DELETE /workers/domains/wd-1");
    // Cloudflare's own record for the binding goes with it.
    expect(writes()).not.toContain(
      "DELETE /zones/zone-1/dns_records/worker-rec",
    );
    const [row] = await ctx.repos.records.findMany({});
    expect(row?.previous).toEqual({
      records: [],
      worker: { service: "lore", environment: "production" },
    });
    // The break-glass reference: what to put back by hand.
    const read = await ctx.api.getHostFrontDoor(
      { params: { hostId: ctx.bay.id } },
      { user: ctx.owner },
    );
    expect(read.replaced).toEqual([
      { hostname: "shop.example.app", was: "Worker lore (production)" },
    ]);

    ctx.cf.requests.length = 0;
    await ctx.api.releaseHostFrontDoorDomain(
      { params: { hostId: ctx.bay.id, hostname: "shop.example.app" } },
      { user: ctx.owner },
    );

    expect(writes()).toEqual([
      "DELETE /zones/zone-1/dns_records/cname-1",
      "PUT /workers/domains",
    ]);
    expect(ctx.cf.requests.at(-1)?.body).toEqual({
      hostname: "shop.example.app",
      service: "lore",
      environment: "production",
      zone_id: "zone-1",
    });
  });

  it("releases: the A record back, ownership dropped, the machine told", async ({
    expect,
  }) => {
    await adopt();
    ctx.cf.reply("GET", "/zones/zone-1/dns_records", { data: [] });
    ctx.cf.requests.length = 0;
    ctx.transport.pushed.length = 0;

    const released = await ctx.api.releaseHostFrontDoorDomain(
      { params: { hostId: ctx.bay.id, hostname: "shop.example.app" } },
      { user: ctx.owner },
    );

    expect(writes()).toEqual([
      "DELETE /zones/zone-1/dns_records/cname-1",
      "POST /zones/zone-1/dns_records",
    ]);
    expect(released.frontDoorDomains ?? []).toEqual([]);
    expect(await ctx.repos.records.findMany({})).toEqual([]);
    expect(ctx.transport.pushed[0]).toMatchObject({ type: "config" });
    expect(
      (ctx.transport.pushed[0] as { frontDoor: { domains?: string[] } })
        .frontDoor.domains,
    ).toBeUndefined();
  });

  it("refuses a domain Lore does not deploy to the host, and a tunnel with no replica", async ({
    expect,
  }) => {
    await expect(sync.adopt(await host(), "other.example.app")).rejects.toThrow(
      /not a domain Lore deploys to home-1/,
    );
    await report(ctx, { supported: true, tunnelId: TUNNEL, connections: 0 });
    await expect(adopt()).rejects.toThrow(/no connected replica/);
    expect(writes()).toEqual([]);
  });
});
