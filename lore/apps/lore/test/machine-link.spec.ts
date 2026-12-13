import { createHash } from "node:crypto";

import { MachineCommandService, MachineService } from "@lore/core/api";
import { MACHINE_WS_PATH, type MachineApi } from "@lore/core/machine";
import { machineCommands, machines } from "@lore/core/schemas";
import { ArtifactService, LoreShipApi } from "@lore/ship/api";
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
});
