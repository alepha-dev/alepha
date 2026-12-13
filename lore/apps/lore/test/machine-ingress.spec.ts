import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import {
  AccountService,
  MachineService,
  ProjectMachineController,
} from "@lore/core/api";
import { machines } from "@lore/core/schemas";
import { createTestProject } from "@lore/core/testing";
import {
  CloudflareAccountService,
  CloudflareProbeService,
  CloudflareTunnelApi,
  LoreShipApi,
  MachineIngressProber,
  MachineIngressService,
} from "@lore/ship/api";
import { appInstances } from "@lore/ship/schemas";
import {
  DeployTestEntities,
  MemoryCloudflareProbeService,
} from "@lore/ship/testing";
import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity, type UserAccountToken } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

/**
 * A machine's cloudflare ingress through an Account (#Q4952): Lore creates
 * the tunnel once, routes the machine's app domains to Bay's front-door
 * listener, hands the machine the tunnel token only, and points DNS at the
 * tunnel once an app answered through it.
 */
const ACCOUNT = "0b5f6a3e-2c0d-4f6e-9a51-6f7a1c2d3e4f";

class FakeAccounts extends CloudflareAccountService {
  refs: Array<string | undefined> = [];
  override async ingressCredential(_projectId: number, ref?: string) {
    this.refs.push(ref);
    return {
      accountId: ref ?? ACCOUNT,
      apiToken: "cf-api-token",
      cloudflareAccountId: "cf-acct",
      zones: [{ id: "z1", name: "example.app" }],
    };
  }
}

class FakeTunnels extends CloudflareTunnelApi {
  calls: string[] = [];
  ingress: Array<{
    hostname: string;
    service: string;
    httpHostHeader?: string;
  }> = [];
  records: Array<{ id: string; type: string; name: string; content: string }> =
    [];
  override async createTunnel(_t: string, _a: string, name: string) {
    this.calls.push(`create ${name.replace(/-[0-9a-f]{8}$/, "")}`);
    return { id: "tun-1" };
  }
  override async tunnelToken() {
    return "eyJ-tunnel-token";
  }
  override async putIngress(
    _t: string,
    _a: string,
    _id: string,
    rules: FakeTunnels["ingress"],
  ) {
    this.ingress = rules;
    this.calls.push(`ingress ${rules.map((r) => r.hostname).join(",")}`);
  }
  override async zoneOf() {
    return { id: "z1", name: "example.app" };
  }
  override async dnsRecords(_t: string, _z: string, name: string) {
    return this.records.filter((r) => r.name === name) as any;
  }
  override async createDnsRecord(_t: string, _z: string, record: any) {
    const row = { id: `r${this.records.length + 1}`, ...record };
    this.records.push(row);
    this.calls.push(`dns+ ${record.name}`);
    return row;
  }
  override async deleteDnsRecord(_t: string, _z: string, id: string) {
    this.records = this.records.filter((r) => r.id !== id);
    this.calls.push(`dns- ${id}`);
  }
}

class ScriptedProber extends MachineIngressProber {
  answer = { status: 200, viaBay: true };
  urls: string[] = [];
  override async reach(url: string) {
    this.urls.push(url);
    return this.answer;
  }
}

class Repos {
  machines = $repository(machines);
  instances = $repository(appInstances);
}

const setup = async () => {
  const alepha = Alepha.create({
    env: {
      LOG_LEVEL: "error",
      DATABASE_URL: ":memory:",
      APP_SECRET: "a-strong-and-unique-app-secret-for-tests",
    },
  });
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with({ provide: CloudflareAccountService, use: FakeAccounts });
  alepha.with({ provide: CloudflareTunnelApi, use: FakeTunnels });
  alepha.with({ provide: MachineIngressProber, use: ScriptedProber });
  alepha.with({
    provide: CloudflareProbeService,
    use: MemoryCloudflareProbeService,
  });
  alepha.with(LoreShipApi);
  const entities = alepha.inject(DeployTestEntities);
  const repos = alepha.inject(Repos);
  await alepha.start();
  return {
    alepha,
    entities,
    repos,
    api: alepha.inject(ProjectMachineController),
    tunnels: alepha.inject(CloudflareTunnelApi) as FakeTunnels,
    prober: alepha.inject(MachineIngressProber) as ScriptedProber,
    ingress: alepha.inject(MachineIngressService),
    accounts: alepha.inject(CloudflareAccountService) as FakeAccounts,
  };
};

describe("MachineIngressService", () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  let ada: UserAccountToken;
  let projectId: number;

  beforeEach(async () => {
    ctx = await setup();
    const row = await ctx.entities.users.create({ username: "ada" });
    ada = { id: row.id, roles: ["user"] };
    projectId = (await createTestProject(ctx.alepha, { createdBy: ada.id })).id;
    await ctx.api.createMachine(
      { params: { projectId }, body: { slug: "box" } },
      { user: ada },
    );
  });
  afterEach(async () => {
    await ctx.alepha.stop();
  });

  const machine = async () =>
    (await ctx.repos.machines.findOne({ where: { slug: { eq: "box" } } }))!;

  const deployOn = async (app: string, domains: string[]) => {
    await ctx.repos.instances.create({
      projectId,
      app,
      env: "production",
      machineId: (await machine()).id,
      domains,
    } as any);
  };

  it("creates the tunnel once, routes the machine's domains and hands over the tunnel token only", async ({
    expect,
  }) => {
    await deployOn("crm", ["CRM.example.app"]);
    const at = { projectId, machine: "box" };
    const set = await ctx.api.setMachineIngress(
      { params: at, body: { mode: "cloudflare", accountId: ACCOUNT } },
      { user: ada },
    );
    expect(set).toMatchObject({
      mode: "cloudflare",
      accountId: ACCOUNT,
      tunnelTokenSet: true,
    });
    expect(ctx.tunnels.calls).toEqual([
      "create bay-box",
      "ingress crm.example.app",
    ]);
    expect(ctx.tunnels.ingress).toEqual([
      { hostname: "crm.example.app", service: "http://10.254.254.1:7880" },
    ]);
    const row = await machine();
    expect(row.config?.apps?.ingress?.cloudflare?.tunnelId).toBe("tun-1");
    expect(
      await ctx.alepha.inject(MachineService).openSecrets(row),
    ).toMatchObject({
      "apps:ingress:cloudflare:tunnelToken": "eyJ-tunnel-token",
    });
    expect(JSON.stringify(row.config)).not.toContain("eyJ-tunnel-token");
    expect(JSON.stringify(row.config)).not.toContain("cf-api-token");

    // Set again: the same tunnel, never a second.
    ctx.tunnels.calls = [];
    await ctx.api.setMachineIngress(
      { params: at, body: { mode: "cloudflare", accountId: ACCOUNT } },
      { user: ada },
    );
    expect(ctx.tunnels.calls).toEqual(["ingress crm.example.app"]);
  });

  it("points DNS at the tunnel only once an app answered through a probe name", async ({
    expect,
  }) => {
    await deployOn("crm", ["crm.example.app"]);
    await ctx.api.setMachineIngress(
      {
        params: { projectId, machine: "box" },
        body: { mode: "cloudflare", accountId: ACCOUNT },
      },
      { user: ada },
    );
    ctx.tunnels.calls = [];

    ctx.prober.answer = { status: 0, viaBay: false };
    await expect(
      ctx.ingress.adopt(await machine(), "crm.example.app"),
    ).rejects.toThrow(/does not answer through the tunnel/);
    expect(ctx.tunnels.records).toEqual([]);
    expect(ctx.tunnels.ingress.map((r) => r.hostname)).toEqual([
      "crm.example.app",
    ]);
    expect(ctx.prober.urls[0]).toMatch(
      /^https:\/\/lore-probe-[0-9a-f]{8}\.example\.app\/$/,
    );

    ctx.prober.answer = { status: 200, viaBay: true };
    await ctx.ingress.adopt(await machine(), "crm.example.app");
    expect(ctx.tunnels.records).toEqual([
      expect.objectContaining({
        type: "CNAME",
        name: "crm.example.app",
        content: "tun-1.cfargotunnel.com",
        proxied: true,
      }),
    ]);
    // Adopted already: nothing more.
    const before = ctx.tunnels.calls.length;
    await ctx.ingress.adopt(await machine(), "crm.example.app");
    expect(ctx.tunnels.calls.length).toBe(before);
  });

  it("takes the project's default account for ingress when none is named, the oldest serving one standing in", async ({
    expect,
  }) => {
    const at = { projectId, machine: "box" };
    await expect(
      ctx.api.setMachineIngress(
        { params: at, body: { mode: "cloudflare" } },
        { user: ada },
      ),
    ).rejects.toThrow(/no account serves ingress in this project/);

    const accounts = ctx.alepha.inject(AccountService);
    const add = (name: string) =>
      accounts.create(
        projectId,
        {
          name,
          provider: "cloudflare",
          capabilities: ["ingress"],
          config: { accountId: "0123456789abcdef0123456789abcdef" },
          secret: "cf-api-token-0123456789abcdef",
        } as never,
        ada,
      );
    const oldest = await add("cf-oldest");
    const chosen = await add("cf-chosen");

    const set = await ctx.api.setMachineIngress(
      { params: at, body: { mode: "cloudflare" } },
      { user: ada },
    );
    expect(set).toMatchObject({
      mode: "cloudflare",
      accountId: oldest.id,
      accountName: "cf-oldest",
      tunnelTokenSet: true,
    });
    expect(ctx.accounts.refs).toEqual([oldest.id]);
    expect(
      await ctx.api.getMachineIngress({ params: at }, { user: ada }),
    ).toMatchObject({ accountId: oldest.id, accountName: "cf-oldest" });

    // Set again without an account: the machine keeps the one it holds,
    // whatever the default now is, and its tunnel's routes are written
    // again through it.
    await accounts.setDefault(projectId, chosen.id, "ingress");
    await deployOn("crm", ["crm.example.app"]);
    ctx.tunnels.calls = [];
    const again = await ctx.api.setMachineIngress(
      { params: at, body: { mode: "cloudflare", replicas: 3 } },
      { user: ada },
    );
    expect(again).toMatchObject({ accountId: oldest.id, replicas: 3 });
    expect(ctx.accounts.refs).toEqual([oldest.id, oldest.id]);
    expect(ctx.tunnels.calls).toEqual(["ingress crm.example.app"]);

    // A machine with no ingress yet takes the default set by hand.
    await ctx.api.createMachine(
      { params: { projectId }, body: { slug: "box-2" } },
      { user: ada },
    );
    const second = await ctx.api.setMachineIngress(
      { params: { projectId, machine: "box-2" }, body: { mode: "cloudflare" } },
      { user: ada },
    );
    expect(second).toMatchObject({
      accountId: chosen.id,
      accountName: "cf-chosen",
    });
  });

  it("leaves a name that already points somewhere, and refuses one no app on the machine has", async ({
    expect,
  }) => {
    await deployOn("crm", ["crm.example.app"]);
    await ctx.api.setMachineIngress(
      {
        params: { projectId, machine: "box" },
        body: { mode: "cloudflare", accountId: ACCOUNT },
      },
      { user: ada },
    );
    ctx.tunnels.records.push({
      id: "old",
      type: "A",
      name: "crm.example.app",
      content: "203.0.113.7",
    });
    await expect(
      ctx.ingress.adopt(await machine(), "crm.example.app"),
    ).rejects.toThrow(/already has a DNS record/);
    await expect(
      ctx.ingress.adopt(await machine(), "other.example.app"),
    ).rejects.toThrow(/not a domain of an app on box/);
  });
});

describe("MachineIngressProber", () => {
  let server: Server;
  let url: string;
  const answers: Array<{ status: number; marked: boolean; body: string }> = [];

  beforeEach(async () => {
    server = createServer((_req, res) => {
      const next = answers.shift()!;
      res.writeHead(next.status, next.marked ? { "bay-ingress": "1" } : {});
      res.end(next.body);
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  });
  afterEach(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it("reads Bay's mark, and not Bay's own no-app 404 as an app answering", async ({
    expect,
  }) => {
    const prober = Alepha.create().inject(MachineIngressProber);
    const once = (prober as any).once.bind(prober);
    answers.push(
      { status: 200, marked: true, body: "hi" },
      { status: 404, marked: true, body: "no app registered for host crm" },
      { status: 404, marked: true, body: "Not found" },
      { status: 200, marked: false, body: "elsewhere" },
    );
    expect(await once(url)).toEqual({ status: 200, viaBay: true });
    expect(await once(url)).toEqual({ status: 404, viaBay: false });
    expect(await once(url)).toEqual({ status: 404, viaBay: true });
    expect(await once(url)).toEqual({ status: 200, viaBay: false });
  });
});
