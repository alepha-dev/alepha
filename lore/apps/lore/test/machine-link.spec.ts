import { createHash } from "node:crypto";

import {
  MachineCommandService,
  MachineConsoleService,
  MachineService,
} from "@lore/core/api";
import {
  MACHINE_WS_PATH,
  type MachineApi,
  machineHelloFrameSchema,
  machineUpgradePayloadSchema,
} from "@lore/core/machine";
import { BayUpgrade, machineCommands, machines } from "@lore/core/schemas";
import { ArtifactService, LoreShipApi, StackMachines } from "@lore/ship/api";
import { artifacts } from "@lore/ship/schemas";
import {
  createTestProject,
  DeployTestEntities,
  packedArtifact,
} from "@lore/ship/testing";
import { Alepha } from "alepha";
import { FileService } from "alepha/api/files";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer, NodeHttpServerProvider } from "alepha/server";
import {
  AlephaServerLinks,
  AlephaServerLinksClient,
  LinkProvider,
  ServerLinksProvider,
} from "alepha/server/links";
import { afterEach, describe, it } from "vitest";
import WebSocket from "ws";

/**
 * The machine link end to end, as the TypeScript Bay drives it: enrol
 * through `$client`, find the machine API in `/api/_links` only with the
 * machine's bearer, pull an artifact with its headers, upload a multipart
 * answer, and receive a command over `/ws/machines`.
 */
class Repos {
  machines = $repository(machines);
  commands = $repository(machineCommands);
  artifacts = $repository(artifacts);
}

const started: Alepha[] = [];

afterEach(async () => {
  for (const alepha of started.splice(0)) {
    await alepha.stop().catch(() => {});
  }
});

const setup = async () => {
  const lore = Alepha.create({
    env: {
      LOG_LEVEL: "error",
      DATABASE_URL: ":memory:",
      APP_SECRET: "a-strong-and-unique-app-secret-for-tests",
    },
  });
  lore.with(AlephaOrm);
  lore.with(AlephaServer);
  lore.with(AlephaServerLinks);
  lore.with(AlephaSecurity);
  lore.with(AlephaEmail);
  lore.with(AlephaApiUsers);
  lore.with(LoreShipApi);
  const entities = lore.inject(DeployTestEntities);
  const repos = lore.inject(Repos);
  await lore.start();
  started.push(lore);

  const bay = Alepha.create({ env: { LOG_LEVEL: "error" } }).with(
    AlephaServerLinksClient,
  );
  await bay.start();
  started.push(bay);

  const hostname = lore.inject(NodeHttpServerProvider).hostname;
  const project = await createTestProject(lore);
  void entities;
  const created = await lore.inject(MachineService).create({
    projectId: project.id,
    slug: "box",
  });
  const client = (token: string) =>
    bay.inject(LinkProvider).client<MachineApi>({
      hostname,
      authorization: `Bearer ${token}`,
    });
  const links = (authorization?: string) =>
    fetch(`${hostname}/api/_links`, {
      headers: authorization ? { authorization } : {},
    }).then(
      (res) => res.json() as Promise<{ actions: Record<string, unknown> }>,
    );
  return { lore, repos, hostname, project, created, client, links };
};

const enrolled = async (ctx: Awaited<ReturnType<typeof setup>>) => {
  const answer = await ctx.client(ctx.created.enrolmentToken).machineEnrol({
    body: { version: "0.37.0", platform: "linux", arch: "x64" },
  });
  return answer;
};

describe("the machine link", () => {
  it("enrols through $client and lists the machine API only to a machine", async ({
    expect,
  }) => {
    const ctx = await setup();

    // Nobody but a machine learns the names.
    expect(Object.keys((await ctx.links()).actions)).not.toContain(
      "machineEnrol",
    );
    expect(
      Object.keys((await ctx.links("Bearer mch_live_nope")).actions),
    ).not.toContain("machineArtifact");

    const { machineId, token } = await enrolled(ctx);
    expect(machineId).toBe(ctx.created.machine.id);
    expect(token.startsWith("mch_live_")).toBe(true);
    // One use: a copy of the token cannot mint a second bearer.
    await expect(enrolled(ctx)).rejects.toThrow();

    const listed = Object.keys((await ctx.links(`Bearer ${token}`)).actions);
    expect(listed).toEqual(
      expect.arrayContaining([
        "machineEnrol",
        "machineArtifact",
        "machineResult",
        "machineGitToken",
      ]),
    );
  });

  it("lists a member's routes naming a machine, which are not the machine API (#Q5113)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const user = await ctx.lore
      .inject(DeployTestEntities)
      .users.create({ username: "ada" });

    // A signed-in member, with no machine bearer: what `lore machine jobs`
    // reads before it calls `listHostJobs`.
    const registry = await ctx.lore
      .inject(ServerLinksProvider)
      .getUserApiLinks({ user: { id: user.id, roles: ["user"] } });
    const listed = Object.keys(registry.actions);
    expect(listed).toEqual(
      expect.arrayContaining(["listHostJobs", "cancelHostJob"]),
    );
    // The machine API stays the machine's.
    expect(listed).not.toContain("machineEnrol");
    expect(listed).not.toContain("machineArtifact");
  });

  it("lists the job actions a member calls, Move to included (#Q5293)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const user = await ctx.lore
      .inject(DeployTestEntities)
      .users.create({ username: "grace" });
    const registry = await ctx.lore
      .inject(ServerLinksProvider)
      .getUserApiLinks({ user: { id: user.id, roles: ["user"] } });
    expect(Object.keys(registry.actions)).toEqual(
      expect.arrayContaining(["cancelJob", "moveJob", "pokeJob"]),
    );
  });

  it("refuses an enrolment token that is not one", async ({ expect }) => {
    const ctx = await setup();
    await expect(
      ctx.client("mch_enr_wrong").machineEnrol({
        body: { version: "0.37.0", platform: "linux", arch: "x64" },
      }),
    ).rejects.toThrow();
  });

  it("pulls an artifact with its headers and uploads a multipart answer", async ({
    expect,
  }) => {
    const ctx = await setup();
    const { token } = await enrolled(ctx);
    const machine = await ctx.repos.machines.getOne({
      where: { id: { eq: ctx.created.machine.id } },
    });

    const file = await packedArtifact({ filler: crypto.randomUUID() });
    const bytes = new Uint8Array(await file.arrayBuffer());
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const stored = await ctx.lore
      .inject(FileService)
      .uploadFile(file, { bucket: ArtifactService.BUCKET });
    const artifact = await ctx.repos.artifacts.create({
      projectId: ctx.project.id,
      app: "my-app",
      tag: "v1",
      runtime: "node",
      sha256,
      size: bytes.length,
      fileId: stored.id,
    });

    const commands = ctx.lore.inject(MachineCommandService);
    const command = await commands.markSent(
      await commands.enqueue(machine, {
        kind: "deploy",
        payload: {
          app: "my-app",
          environment: "production",
          artifact: { id: artifact.id, sha256, size: bytes.length },
        },
      }),
    );

    const api = ctx.client(token);
    const pulled = await api.machineArtifact.fetch({
      params: { id: command.id },
    });
    expect(pulled.headers.get("x-artifact-sha256")).toBe(sha256);
    expect(pulled.headers.get("content-length")).toBe(String(bytes.length));
    expect(pulled.headers.get("cache-control")).toBe("no-store");
    expect(pulled.headers.get("etag")).toBeNull();

    const answer = await api.machineResult({
      params: { id: command.id },
      body: {
        file: new File(['{"ok":true}'], "result.json", {
          type: "application/json",
        }),
      },
    });
    expect(answer).toEqual({ stored: true });
    const row = await ctx.repos.commands.getOne({
      where: { id: { eq: command.id } },
    });
    expect(row.resultFileId).toBeDefined();

    // Accepted once.
    await expect(
      api.machineResult({
        params: { id: command.id },
        body: { file: new File(["{}"], "again.json") },
      }),
    ).rejects.toThrow();

    // A machine bearer of another machine pulls nothing.
    const other = await ctx.lore.inject(MachineService).create({
      projectId: ctx.project.id,
      slug: "other",
    });
    const { token: otherToken } = await ctx
      .client(other.enrolmentToken)
      .machineEnrol({
        body: { version: "0.37.0", platform: "linux", arch: "x64" },
      });
    await expect(
      ctx.client(otherToken).machineArtifact.fetch({
        params: { id: command.id },
      }),
    ).rejects.toThrow();
  });

  it("fails a command, never sent, whose beforeSend throws (#Q5261)", async ({
    expect,
  }) => {
    const ctx = await setup();
    await enrolled(ctx);
    const machine = await ctx.repos.machines.getOne({
      where: { id: { eq: ctx.created.machine.id } },
    });
    const commands = ctx.lore.inject(MachineCommandService);
    let seen: string | undefined;
    const progressed: string[] = [];
    ctx.lore.events.on("machine:command:progressed", ({ command }) => {
      progressed.push(`${command.id}:${command.status}`);
    });

    await expect(
      commands.enqueue(
        machine,
        { kind: "restart", payload: { app: "my-app", environment: "dev" } },
        undefined,
        {
          beforeSend: async (command) => {
            seen = command.id;
            throw new Error("the deploy row could not be written");
          },
        },
      ),
    ).rejects.toThrow("the deploy row could not be written");

    const row = await ctx.repos.commands.getOne({
      where: { id: { eq: seen! } },
    });
    expect(row).toMatchObject({
      status: "failed",
      reason: "Not sent: the deploy row could not be written",
    });
    expect(await commands.pendingFor(machine.id)).toEqual([]);
    // Said, so a deploy row written before the throw follows it.
    expect(progressed).toEqual([`${seen}:failed`]);
  });

  it("delivers commands and config over /ws/machines", async ({ expect }) => {
    const ctx = await setup();
    const { token } = await enrolled(ctx);
    const machine = await ctx.repos.machines.getOne({
      where: { id: { eq: ctx.created.machine.id } },
    });
    // Queued while the machine is away: delivered on its hello.
    const queued = await ctx.lore
      .inject(MachineCommandService)
      .enqueue(machine, {
        kind: "restart",
        payload: { app: "my-app", environment: "production" },
      });
    await ctx.lore
      .inject(MachineService)
      .setConfig(machine.id, { metrics: { interval: "30s" } });

    const frames: Array<Record<string, any>> = [];
    const ws = new WebSocket(
      ctx.hostname.replace("http://", "ws://") + MACHINE_WS_PATH,
      { headers: { authorization: `Bearer ${token}` } },
    );
    ws.on("message", (data: Buffer) => {
      frames.push(JSON.parse(data.toString("utf8")));
    });
    await new Promise((resolve, reject) => {
      ws.on("open", resolve);
      ws.on("error", reject);
    });
    ws.send(
      JSON.stringify({
        type: "hello",
        version: "0.37.0",
        platform: "linux",
        arch: "x64",
        modules: ["metrics"],
        configRevision: 0,
      }),
    );

    const until = async (what: (f: Record<string, any>) => boolean) => {
      const deadline = Date.now() + 2_000;
      while (!frames.some(what)) {
        if (Date.now() > deadline) throw new Error("no such frame");
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return frames.find(what)!;
    };

    expect(await until((f) => f.type === "welcome")).toEqual(
      expect.objectContaining({ type: "welcome", machineId: machine.id }),
    );
    expect(await until((f) => f.type === "config")).toEqual(
      expect.objectContaining({
        type: "config",
        revision: 1,
        config: { metrics: { interval: "30s" } },
      }),
    );
    expect(await until((f) => f.type === "command")).toEqual(
      expect.objectContaining({ id: queued.id, kind: "restart" }),
    );

    ws.send(JSON.stringify({ type: "ack", id: queued.id, status: "done" }));
    ws.send(
      JSON.stringify({ type: "config-ack", revision: 1, status: "applied" }),
    );
    const deadline = Date.now() + 2_000;
    for (;;) {
      const row = await ctx.repos.commands.getOne({
        where: { id: { eq: queued.id } },
      });
      const now = await ctx.repos.machines.getOne({
        where: { id: { eq: machine.id } },
      });
      if (row.status === "done" && now.configAckRevision === 1) {
        expect(now.connectedAt).toBeDefined();
        expect(now.enrolmentHash).toBeUndefined();
        break;
      }
      if (Date.now() > deadline) throw new Error("not settled");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    // A command queued while connected goes straight down the link.
    const live = await ctx.lore
      .inject(MachineCommandService)
      .enqueue(
        await ctx.repos.machines.getOne({ where: { id: { eq: machine.id } } }),
        { kind: "restart", payload: { app: "my-app", environment: "staging" } },
      );
    expect(await until((f) => f.id === live.id)).toEqual(
      expect.objectContaining({ type: "command", kind: "restart" }),
    );
    ws.close();
  });

  it("links a Bay whose version carries a prerelease tag (#Q5265)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const { token } = await ctx
      .client(ctx.created.enrolmentToken)
      .machineEnrol({
        body: { version: "1.2.3-q5218", platform: "linux", arch: "x64" },
      });
    const machineId = ctx.created.machine.id;

    const frames: Array<Record<string, any>> = [];
    const ws = new WebSocket(
      ctx.hostname.replace("http://", "ws://") + MACHINE_WS_PATH,
      { headers: { authorization: `Bearer ${token}` } },
    );
    ws.on("message", (data: Buffer) => {
      frames.push(JSON.parse(data.toString("utf8")));
    });
    await new Promise((resolve, reject) => {
      ws.on("open", resolve);
      ws.on("error", reject);
    });
    ws.send(
      JSON.stringify({
        type: "hello",
        version: "1.2.3-q5218",
        platform: "darwin",
        arch: "arm64",
        modules: ["metrics", "apps"],
        configRevision: 0,
      }),
    );

    const deadline = Date.now() + 2_000;
    for (;;) {
      const row = await ctx.repos.machines.getOne({
        where: { id: { eq: machineId } },
      });
      if (row.platform === "darwin") {
        expect(row.version).toBe("1.2.3-q5218");
        expect(row.arch).toBe("arm64");
        expect(row.modules).toEqual(["metrics", "apps"]);
        break;
      }
      if (Date.now() > deadline) throw new Error("hello not recorded");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    // Lore writes the hello, then sends the welcome: wait for the frame.
    const welcomed = Date.now() + 2_000;
    while (!frames.some((f) => f.type === "welcome")) {
      if (Date.now() > welcomed) throw new Error("no welcome");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(frames.some((f) => "error" in f)).toBe(false);
    ws.close();
  });

  it("keeps an upgrade to an exact release, which a prerelease sorts below (#Q5265, #Q5296)", ({
    expect,
  }) => {
    expect(
      machineUpgradePayloadSchema.safeParse({ version: "1.2.4-rc.1" }).success,
    ).toBe(false);
    expect(
      machineUpgradePayloadSchema.safeParse({ version: "1.2.4" }).success,
    ).toBe(true);
    expect(BayUpgrade.compare("1.3.0", "1.2.3-q5218")).toBeGreaterThan(0);
    expect(BayUpgrade.compare("1.2.3", "1.2.3-q5218")).toBeGreaterThan(0);
    expect(BayUpgrade.compare("1.2.2", "1.2.3-q5218")).toBeLessThan(0);
    expect(BayUpgrade.compare("1.2.3-q5218", "1.2.3-q5218")).toBe(0);
    expect(BayUpgrade.compare("1.2.3-rc.1", "1.2.3-q5218")).toBeUndefined();
    expect(BayUpgrade.compare("1.3.0", "1.2.3-12-g4ad66a8")).toBeUndefined();
    expect(
      BayUpgrade.compare("1.3.0", "1.2.3-12-g4AD66a8-dirty"),
    ).toBeUndefined();
    expect(BayUpgrade.compare("1.3.0", "1.2.3+build")).toBeUndefined();
    expect(BayUpgrade.isVersion("1.2.3-q5218")).toBe(false);
    // A build of the latest channel (#Q6578), by its number.
    expect(BayUpgrade.isVersion("1.2.4-latest.42")).toBe(true);
    expect(BayUpgrade.isVersion("1.2.4-latest.042")).toBe(false);
    expect(BayUpgrade.isVersion("1.2.4-latest")).toBe(false);
    expect(
      BayUpgrade.compare("1.2.4-latest.10", "1.2.4-latest.9"),
    ).toBeGreaterThan(0);
    expect(BayUpgrade.compare("1.2.4-latest.10", "1.2.3")).toBeGreaterThan(0);
    expect(BayUpgrade.compare("1.2.4", "1.2.4-latest.10")).toBeGreaterThan(0);
    expect(BayUpgrade.compare("1.2.4-latest.10", "1.2.4-rc.1")).toBeUndefined();
    expect(BayUpgrade.targetOf("1.2.4-latest.10")).toBeUndefined();
    expect(
      machineHelloFrameSchema.shape.version.safeParse("latest").success,
    ).toBe(false);
  });

  it("keeps what the machine set locally when Lore pushes, and deploys on its reported modules (#Q5123)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const { token } = await enrolled(ctx);
    const machineId = ctx.created.machine.id;
    const row = () =>
      ctx.repos.machines.getOne({ where: { id: { eq: machineId } } });

    const frames: Array<Record<string, any>> = [];
    const ws = new WebSocket(
      ctx.hostname.replace("http://", "ws://") + MACHINE_WS_PATH,
      { headers: { authorization: `Bearer ${token}` } },
    );
    ws.on("message", (data: Buffer) => {
      frames.push(JSON.parse(data.toString("utf8")));
    });
    await new Promise((resolve, reject) => {
      ws.on("open", resolve);
      ws.on("error", reject);
    });
    const hello = (modules: string[], config: Record<string, unknown>) =>
      ws.send(
        JSON.stringify({
          type: "hello",
          version: "0.37.0",
          platform: "linux",
          arch: "x64",
          modules,
          configRevision: 0,
          config,
        }),
      );
    const settle = async (what: () => Promise<boolean> | boolean) => {
      const deadline = Date.now() + 2_000;
      while (!(await what())) {
        if (Date.now() > deadline) throw new Error("not settled");
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    };

    // Enrolled with metrics on: Lore's copy starts from what it reports.
    hello(["metrics"], { metrics: { interval: "1m" } });
    await settle(() => frames.some((f) => f.type === "welcome"));
    await settle(async () => (await row()).config?.metrics !== undefined);
    expect((await row()).config).toEqual({ metrics: { interval: "1m" } });

    // Refused before apps are on: the machine says it does not run them.
    const onMachines = ctx.lore.inject(StackMachines);
    await expect(
      onMachines.machineFor(ctx.project.id, machineId, "this stack", {
        deploy: true,
      }),
    ).rejects.toThrow(/does not run apps/);

    // `bay set apps true` on the machine: it says hello again, and Lore's
    // copy follows. A secret or the machine's own section is never kept.
    // Nor a key only Lore writes (the tunnel it acts on with the project's
    // credentials), nor a fact of the host.
    hello(["metrics", "apps"], {
      metrics: { interval: "1m" },
      apps: {
        enabled: true,
        backup: { secretAccessKey: "leak" },
        ingress: { cloudflare: { tunnelId: "someone-elses-tunnel" } },
      },
      runners: { user: "bay-runner" },
      lore: { url: "http://evil" },
    });
    await settle(async () => (await row()).modules?.includes("apps") === true);
    await settle(async () => (await row()).config?.apps !== undefined);
    expect((await row()).config).toEqual({
      metrics: { interval: "1m" },
      apps: { enabled: true },
    });

    // An ingress set from Lore keeps apps on in what it pushes.
    await ctx.lore
      .inject(MachineConsoleService)
      .setIngress(await row(), { mode: "caddy", acmeEmail: "ops@example.app" });
    await settle(() => frames.some((f) => f.type === "config"));
    const pushed = frames.find((f) => f.type === "config")!;
    expect(pushed.config.apps.enabled).toBe(true);
    expect(pushed.config.metrics).toEqual({ interval: "1m" });
    expect(pushed.config.apps.ingress).toEqual(
      expect.objectContaining({
        mode: "caddy",
        caddy: expect.objectContaining({ acmeEmail: "ops@example.app" }),
      }),
    );

    // A hello at an older revision than Lore's has a push to apply: Lore's
    // copy is not taken back to it.
    hello(["metrics", "apps"], { metrics: { interval: "1m" } });
    await settle(() => frames.filter((f) => f.type === "welcome").length === 3);
    expect(((await row()).config as any).apps.ingress.mode).toBe("caddy");

    // The deploy check reads the machine's modules, not Lore's copy.
    await expect(
      onMachines.machineFor(ctx.project.id, machineId, "this stack", {
        deploy: true,
      }),
    ).resolves.toEqual(expect.objectContaining({ id: machineId }));
    await ctx.repos.machines.updateById(machineId, { modules: ["metrics"] });
    await expect(
      onMachines.machineFor(ctx.project.id, machineId, "this stack", {
        deploy: true,
      }),
    ).rejects.toThrow(/does not run apps/);
    ws.close();
  });
});
