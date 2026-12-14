import { readFileSync } from "node:fs";
import { join } from "node:path";

import { MachineCommandService } from "@lore/core/api";
import {
  machineAppDeployPayloadSchema,
  machineCommandFrameSchema,
} from "@lore/core/machine";
import { ackMachineCommand } from "@lore/core/testing/machines";
import type { Alepha } from "alepha";
import { NodeHttpServerProvider } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  AppController,
  AppSecretController,
  ArtifactController,
  DeployController,
  DeployService,
} from "../src/api/index.ts";
import { packedArtifact } from "../src/testing/index.ts";
import {
  bootStackSpec,
  createInstance,
  enrolledMachine,
  stackWorld,
} from "./support/stackWorld.ts";

/**
 * A copy outside any stack, pointed at a machine, deploys through the
 * machine's command queue (#Q2706, #Q5091). Before, the row went to the
 * Worker's Cloudflare run and failed with "names no Cloudflare account".
 */
const wire = (name: string) =>
  JSON.parse(
    readFileSync(
      join(import.meta.dirname, "fixtures/bay/wire-v1", name),
      "utf8",
    ),
  );

describe("an app deploy to a machine", () => {
  let alepha: Alepha;

  beforeEach(async () => {
    alepha = await bootStackSpec();
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const arrange = async (
    runtimes: Array<{ runtime: string }> = [{ runtime: "node" }],
  ) => {
    const w = await stackWorld(alepha);
    const { machine, secret } = await enrolledMachine(alepha, w);
    const instance = await createInstance(
      alepha,
      w,
      "minpricing",
      "production",
    );
    await alepha.inject(AppController).updateApp.fetch(
      {
        params: {
          projectId: w.project.id,
          app: "minpricing",
          env: "production",
        },
        body: { machineId: machine.id },
      },
      { user: w.user },
    );
    const file = await packedArtifact({
      manifest: { runtimes },
    });
    await alepha.inject(ArtifactController).pushArtifact.fetch(
      {
        params: { projectId: w.project.id },
        body: { app: "minpricing", tag: "latest", file },
      },
      { user: w.user },
    );
    await alepha.inject(AppSecretController).setAppSecret.fetch(
      {
        params: { projectId: w.project.id, instanceId: instance.id },
        body: { key: "API_KEY", value: "bay-api-key" },
      },
      { user: w.user },
    );
    return { w, machineId: machine.id, secret, instance };
  };

  const deploy = (a: Awaited<ReturnType<typeof arrange>>) =>
    alepha.inject(DeployService).queue({
      projectId: a.w.project.id,
      instanceId: a.instance.id,
      tag: "latest",
    });

  const frameOf = async (
    a: Awaited<ReturnType<typeof arrange>>,
    row: { commandId?: string | null },
  ) =>
    alepha.inject(MachineCommandService).frameOf(
      await a.w.rows.commands.getOne({
        where: { id: { eq: row.commandId ?? "" } },
      }),
    );

  /** What Bay reports of a finished deploy: its `outcome.json`, then the ack. */
  const ack = (
    a: Awaited<ReturnType<typeof arrange>>,
    row: { commandId?: string | null },
    frame: {
      status: "running" | "done" | "failed";
      step?: string;
      outcome?: Record<string, unknown>;
    },
  ) =>
    ackMachineCommand(alepha, a.machineId, {
      id: row.commandId ?? "",
      status: frame.status,
      ...(frame.step ? { step: frame.step } : {}),
      ...(frame.outcome
        ? { outcome: { status: frame.status, ...frame.outcome } as never }
        : {}),
    });

  it("queues a deploy command for the machine, shaped like Bay's wire fixture", async ({
    expect,
  }) => {
    const a = await arrange();
    const row = await deploy(a);
    expect(row.commandId).toBeDefined();
    const command = await a.w.rows.commands.getOne({
      where: { id: { eq: row.commandId ?? "" } },
    });
    expect(command.machineId).toBe(a.machineId);
    const frame = alepha.inject(MachineCommandService).frameOf(command);
    machineCommandFrameSchema.parse(frame);
    machineAppDeployPayloadSchema.parse(frame.payload);
    expect(frame).toMatchObject({
      kind: "deploy",
      payload: {
        app: "minpricing",
        environment: "production",
        artifact: { id: row.artifactId, sha256: row.sha256 },
      },
    });
    // ⚠️ The segment the copy is named with has to reach the machine: without
    // it Bay runs `<app>/<env>` and Lore asks for `<project>-<app>` (#Q3285).
    expect(a.w.project.slug).toBeTruthy();
    expect(command.payload.project).toBe(a.w.project.slug);
    expect(frame.payload.project).toBe(a.w.project.slug);
    // The project segment is optional on the wire; every other key is Bay's,
    // the frame's own `type`, `id` and `kind` set apart from the payload.
    const { type, id, kind, ...fields } = wire("command-deploy.json");
    expect(
      Object.keys(frame.payload)
        .filter((k) => k !== "project")
        .sort(),
    ).toEqual(Object.keys(fields).sort());
    expect(frame.payload).not.toHaveProperty("stack");
  });

  it("names the bun slice of a universal archive only when the deploy asked for it", async ({
    expect,
  }) => {
    // One archive for every runtime (#Q5007): Bay runs its declared order,
    // node, unless the command names the slice.
    const a = await arrange([
      { runtime: "node" },
      { runtime: "workerd" },
      { runtime: "bun" },
    ]);

    const bun = await alepha.inject(DeployService).queue({
      projectId: a.w.project.id,
      instanceId: a.instance.id,
      tag: "latest",
      runtime: "bun",
    });
    expect((await frameOf(a, bun)).payload.runtime).toBe("bun");

    const plain = await deploy(a);
    expect(plain.artifactId).toBe(bun.artifactId);
    expect((await frameOf(a, plain)).payload).not.toHaveProperty("runtime");
  });

  it("sends the replica count only when the deploy set one", async ({
    expect,
  }) => {
    const a = await arrange();
    const three = await alepha.inject(DeployService).queue({
      projectId: a.w.project.id,
      instanceId: a.instance.id,
      tag: "latest",
      replicas: 3,
    });
    expect((await frameOf(a, three)).payload.replicas).toBe(3);

    const kept = await deploy(a);
    expect((await frameOf(a, kept)).payload).not.toHaveProperty("replicas");
  });

  it("follows the machine's acks to succeeded, and the run job leaves the row alone", async ({
    expect,
  }) => {
    const a = await arrange();
    const row = await deploy(a);
    expect(await alepha.inject(DeployService).run(row)).toBe("done");
    await ack(a, row, { status: "running", step: "deploying" });
    const list = () =>
      alepha.inject(DeployService).list(a.w.project.id, a.instance.id);
    expect((await list())[0].status).toBe("running");
    await ack(a, row, { status: "done" });
    const [after] = await list();
    expect(after).toMatchObject({ status: "succeeded" });
    expect(after.error).toBeUndefined();
  });

  it("records where the machine says the copy answers, on the row and on an address-less copy (#Q3155)", async ({
    expect,
  }) => {
    const a = await arrange();
    const row = await deploy(a);
    await alepha.inject(DeployService).run(row);
    await ack(a, row, {
      status: "done",
      outcome: { url: "https://minpricing-production.bay.example.com/" },
    });

    const [after] = await alepha
      .inject(DeployService)
      .list(a.w.project.id, a.instance.id);
    expect(after.url).toBe("https://minpricing-production.bay.example.com");
    const copy = await a.w.rows.instances.findById(a.instance.id);
    expect(copy?.url).toBe("https://minpricing-production.bay.example.com");
  });

  it("says on the deploy's log where the APP_SECRET came from, and the machine's warning", async ({
    expect,
  }) => {
    // A recovery that restored the data on a new key locked every MFA user
    // out while every check was green: the deploy now says so where it is read.
    const a = await arrange();
    const row = await deploy(a);
    await alepha.inject(DeployService).run(row);
    await ack(a, row, {
      status: "done",
      outcome: {
        appSecretSource: "minted",
        warning:
          "demo/production runs on a NEW APP_SECRET over data restored from a backup that carried none",
      },
    });

    const [after] = await alepha
      .inject(DeployService)
      .list(a.w.project.id, a.instance.id);
    const lines = after.log.map((line) => line.text);
    expect(lines).toContain("APP_SECRET: minted by the machine, a new key");
    expect(lines).toContain(
      "Warning: demo/production runs on a NEW APP_SECRET over data restored from a backup that carried none",
    );
  });

  it("keeps a copy's own address, and drops an address that is not http(s)", async ({
    expect,
  }) => {
    const a = await arrange();
    await a.w.rows.instances.updateById(a.instance.id, {
      url: "https://minpricing.example.com",
    });
    const row = await deploy(a);
    await alepha.inject(DeployService).run(row);
    await ack(a, row, {
      status: "done",
      outcome: { url: "javascript:alert(1)" },
    });

    const [after] = await alepha
      .inject(DeployService)
      .list(a.w.project.id, a.instance.id);
    expect(after.status).toBe("succeeded");
    expect(after.url).toBeUndefined();
    const copy = await a.w.rows.instances.findById(a.instance.id);
    expect(copy?.url).toBe("https://minpricing.example.com");
  });

  it("sends the domains set from Lore with the deploy, and takes the canonical one as the copy's address (#Q3796)", async ({
    expect,
  }) => {
    const a = await arrange();
    const update = (domains: string[] | null) =>
      alepha.inject(AppController).updateApp.fetch(
        {
          params: {
            projectId: a.w.project.id,
            app: "minpricing",
            env: "production",
          },
          body: { domains },
        },
        { user: a.w.user },
      );

    await expect(update(["https://app.example.com"])).rejects.toThrow(
      "is not a host name",
    );
    const saved = await update([
      " App.Example.com ",
      "www.example.com",
      "app.example.com",
    ]);
    expect(saved.data.domains).toEqual(["app.example.com", "www.example.com"]);

    // A copy that already had an address follows the canonical domain.
    await a.w.rows.instances.updateById(a.instance.id, {
      url: "https://minpricing.bay.example.com",
    });
    const row = await deploy(a);
    expect((await frameOf(a, row)).payload.domains).toEqual([
      "app.example.com",
      "www.example.com",
    ]);
    await alepha.inject(DeployService).run(row);
    await ack(a, row, {
      status: "done",
      outcome: { url: "https://app.example.com/" },
    });
    const copy = await a.w.rows.instances.findById(a.instance.id);
    expect(copy?.url).toBe("https://app.example.com");

    // Cleared, the next deploy sends none and the machine keeps its own.
    const cleared = await update([]);
    expect(cleared.data.domains).toBeUndefined();
    const next = await deploy(a);
    expect((await frameOf(a, next)).payload).not.toHaveProperty("domains");
  });

  it("hands the machine that copy's own variables", async ({ expect }) => {
    const a = await arrange();
    const row = await deploy(a);
    await a.w.rows.commands.updateById(row.commandId ?? "", {
      status: "running",
    });
    const base = alepha.inject(NodeHttpServerProvider).hostname;
    const res = await fetch(
      `${base}/api/machines/commands/${row.commandId}/secrets`,
      {
        headers: { authorization: `Bearer ${a.secret}` },
      },
    );
    expect(await res.json()).toMatchObject({ API_KEY: "bay-api-key" });
  });

  it("goes through the Deploy tab's endpoint the same way", async ({
    expect,
  }) => {
    const a = await arrange();
    const started = (
      await alepha.inject(DeployController).startDeploy.fetch(
        {
          params: { projectId: a.w.project.id, instanceId: a.instance.id },
          body: { tag: "latest" },
        },
        { user: a.w.user },
      )
    ).data;
    expect(started.status).toBe("queued");
    const commands = await a.w.rows.commands.findMany({});
    expect(commands.map((c) => c.kind)).toEqual(["deploy"]);
  });
});
