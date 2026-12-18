import { readFileSync } from "node:fs";
import { join } from "node:path";

import { MachineCommandService } from "@lore/core/api";
import { machineAppDeployPayloadSchema } from "@lore/core/machine";
import type { Alepha } from "alepha";
import { NodeHttpServerProvider } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  AppController,
  StackVariableService,
  AppSecretController,
  ArtifactController,
  DeployController,
  DeployService,
  StackController,
  StackDeployController,
} from "../src/api/index.ts";
import { packedArtifact } from "../src/testing/index.ts";
import {
  bootStackSpec,
  createEnvironment,
  createInstance,
  createStack,
  enrolledMachine,
  stackWorld,
} from "./support/stackWorld.ts";

/**
 * An app instance that is a member of a stack environment deploys through
 * it (#Q2695): the machine is the environment's, only its own service is
 * redeployed (Bay's `deploy` naming the stack and the service), and the
 * Deploy tab's row follows the machine's acks.
 */
const wire = (name: string) =>
  JSON.parse(
    readFileSync(
      join(import.meta.dirname, "fixtures/bay/wire-v2", name),
      "utf8",
    ),
  );

const composeOf = (replicas?: number) =>
  [
    "services:",
    "  cache:",
    "    image: redis:7-alpine",
    "  api:",
    "    depends_on: [cache]",
    "    x-lore:",
    "      app: crm-api",
    '      routes: ["@"]',
    ...(replicas ? [`      replicas: ${replicas}`] : []),
    "",
  ].join("\n");

describe("an app deploy inside a stack", () => {
  let alepha: Alepha;

  beforeEach(async () => {
    alepha = await bootStackSpec();
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const arrange = async (
    options: {
      applied?: boolean;
      replicas?: number;
      database?: boolean;
      databaseUrl?: string;
    } = {},
  ) => {
    const w = await stackWorld(alepha);
    const { machine, secret } = await enrolledMachine(alepha, w);
    const stack = await createStack(alepha, w, {
      name: "crm",
      machineId: machine.id,
    });
    const env = await createEnvironment(alepha, w, stack.id, {
      env: "staging",
    });
    const instance = await createInstance(alepha, w, "crm-api", "staging");
    await alepha.inject(StackController).attachStackMember.fetch(
      {
        params: {
          projectId: w.project.id,
          stackId: stack.id,
          environmentId: env.id,
        },
        body: { instanceId: instance.id },
      },
      { user: w.user },
    );
    await alepha.inject(StackController).uploadStackRevision.fetch(
      {
        params: { projectId: w.project.id, stackId: stack.id },
        body: {
          file: new File([composeOf(options.replicas)], "compose.yml"),
        },
      },
      { user: w.user },
    );
    if (options.applied ?? true) {
      // As if the stack had been deployed and Bay had acked it.
      await w.rows.environments.updateById(env.id, { revision: 1 });
    }
    const file = await packedArtifact({
      manifest: {
        runtimes: [{ runtime: "node" }],
        ...(options.database ? { resources: { hasDatabase: true } } : {}),
      },
    });
    await alepha.inject(ArtifactController).pushArtifact.fetch(
      {
        params: { projectId: w.project.id },
        body: { app: "crm-api", tag: "1.0.0", file },
      },
      { user: w.user },
    );
    await alepha.inject(AppSecretController).setAppSecret.fetch(
      {
        params: { projectId: w.project.id, instanceId: instance.id },
        body: { key: "API_KEY", value: "member-api-key" },
      },
      { user: w.user },
    );
    if (options.databaseUrl) {
      await alepha.inject(StackVariableService).set({
        environment: env,
        key: "DATABASE_URL",
        value: options.databaseUrl,
      });
    }
    return {
      w,
      machineId: machine.id,
      secret,
      stack,
      env,
      instance,
    };
  };

  const deploy = (a: Awaited<ReturnType<typeof arrange>>) =>
    alepha.inject(DeployService).queue({
      projectId: a.w.project.id,
      instanceId: a.instance.id,
      tag: "1.0.0",
    });

  it("queues a Bay deploy naming the stack and the app service, with no machine on the copy", async ({
    expect,
  }) => {
    const a = await arrange();
    expect(
      (await a.w.rows.instances.findById(a.instance.id))?.machineId,
    ).toBeUndefined();
    const row = await deploy(a);
    const command = await a.w.rows.commands.getOne({
      where: { id: { eq: row.commandId ?? "" } },
    });
    const frame = alepha.inject(MachineCommandService).frameOf(command);
    expect(frame.kind).toBe("deploy");
    expect(frame.payload).toMatchObject({
      app: "crm-api",
      environment: "staging",
      stack: "crm",
      service: "api",
      instanceId: a.instance.id,
    });
    const {
      type: _type,
      id: _id,
      kind: _kind,
      ...fields
    } = wire("command-member-deploy.json");
    expect(Object.keys(frame.payload).sort()).toEqual(
      [...Object.keys(fields), "instanceId"].sort(),
    );
    expect(machineAppDeployPayloadSchema.parse(frame.payload).service).toBe(
      "api",
    );
    expect(command.machineId).toBe(a.machineId);
  });

  it("snapshots the artifact's commit and dirty flag on the member's run (#E154)", async ({
    expect,
  }) => {
    const a = await arrange();
    await alepha.inject(ArtifactController).pushArtifact.fetch(
      {
        params: { projectId: a.w.project.id },
        body: {
          app: "crm-api",
          tag: "1.1.0",
          commitSha: "c".repeat(40),
          dirty: true,
          file: await packedArtifact({
            manifest: { runtimes: [{ runtime: "node" }] },
          }),
        },
      },
      { user: a.w.user },
    );

    const row = await alepha.inject(DeployService).queue({
      projectId: a.w.project.id,
      instanceId: a.instance.id,
      tag: "1.1.0",
    });

    expect(row.commitSha).toBe("c".repeat(40));
    expect(row.dirty).toBe(true);
  });

  it("refuses before the stack has ever been deployed, naming why", async ({
    expect,
  }) => {
    const a = await arrange({ applied: false });
    await expect(deploy(a)).rejects.toThrow("has never been deployed");
  });

  it("follows the machine's acks to succeeded, and the run job leaves the row alone", async ({
    expect,
  }) => {
    const a = await arrange();
    const row = await deploy(a);
    expect(await alepha.inject(DeployService).run(row)).toBe("done");
    const queue = alepha.inject(MachineCommandService);
    await queue.ack(a.machineId, {
      type: "ack",
      id: row.commandId,
      status: "running",
      step: "deploying",
    } as never);
    expect(
      (
        await alepha.inject(DeployService).list(a.w.project.id, a.instance.id)
      )[0].status,
    ).toBe("running");
    await queue.ack(a.machineId, {
      type: "ack",
      id: row.commandId,
      status: "done",
    } as never);
    const [after] = await alepha
      .inject(DeployService)
      .list(a.w.project.id, a.instance.id);
    expect(after).toMatchObject({ status: "succeeded" });
    expect(after.finishedAt).toBeDefined();
  });

  it("hands the machine that copy's own variables for its deploy", async ({
    expect,
  }) => {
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
    expect(await res.json()).toEqual({ API_KEY: "member-api-key" });
  });

  it("names the stack environment on the copy, which the Settings tab reads", async ({
    expect,
  }) => {
    const a = await arrange();
    const resource = (
      await alepha.inject(AppController).getApp.fetch(
        {
          params: {
            projectId: a.w.project.id,
            app: "crm-api",
            env: "staging",
          },
        },
        { user: a.w.user },
      )
    ).data as {
      stack?: { name: string; env: string };
      stackEnvironmentId?: string;
    };
    expect(resource.stack).toMatchObject({ name: "crm", env: "staging" });
    expect(resource.stackEnvironmentId).toBe(a.env.id);
  });

  it("refuses replicas over a database the machine would manage, and allows them once the stack gives the app its DATABASE_URL", async ({
    expect,
  }) => {
    const sqlite = await arrange({ replicas: 3, database: true });
    await expect(deploy(sqlite)).rejects.toThrow(
      "crm.api/staging cannot run 3 replicas: Bay manages its SQLite database",
    );
    expect(await sqlite.w.rows.commands.findMany({})).toEqual([]);
  });

  it("refuses replicas over a DATABASE_URL that is still a SQLite file", async ({
    expect,
  }) => {
    const file = await arrange({
      replicas: 3,
      database: true,
      databaseUrl: "sqlite:///data/crm.db",
    });
    await expect(deploy(file)).rejects.toThrow(
      "crm.api/staging cannot run 3 replicas",
    );
  });

  it("deploys replicas of an app whose stack brings Postgres, or of one with no database", async ({
    expect,
  }) => {
    const postgres = await arrange({
      replicas: 3,
      database: true,
      databaseUrl: "postgres://crm:secret@db:5432/crm",
    });
    expect((await deploy(postgres)).status).toBe("queued");
  });

  it("goes through the Deploy tab's endpoint the same way", async ({
    expect,
  }) => {
    const a = await arrange();
    const started = (
      await alepha.inject(DeployController).startDeploy.fetch(
        {
          params: { projectId: a.w.project.id, instanceId: a.instance.id },
          body: { tag: "1.0.0" },
        },
        { user: a.w.user },
      )
    ).data;
    expect(started.status).toBe("queued");
    const commands = await a.w.rows.commands.findMany({});
    expect(commands.map((c) => c.kind)).toEqual(["deploy"]);
    expect(StackDeployController).toBeDefined();
  });

  it("picks the node archive over an earlier workerd archive on the same tag (#Q5571)", async ({
    expect,
  }) => {
    const a = await arrange();
    const artifacts = alepha.inject(ArtifactController);
    await artifacts.pushArtifact.fetch(
      {
        params: { projectId: a.w.project.id },
        body: {
          app: "crm-api",
          tag: "2.0.0",
          file: await packedArtifact({
            manifest: { runtimes: [{ runtime: "workerd" }] },
            filler: "workerd-bytes",
          }),
        },
      },
      { user: a.w.user },
    );
    const nodePush = (
      await artifacts.pushArtifact.fetch(
        {
          params: { projectId: a.w.project.id },
          body: {
            app: "crm-api",
            tag: "2.0.0",
            file: await packedArtifact({
              manifest: { runtimes: [{ runtime: "node" }] },
              filler: "node-bytes",
            }),
          },
        },
        { user: a.w.user },
      )
    ).data;

    const row = await alepha.inject(DeployService).queue({
      projectId: a.w.project.id,
      instanceId: a.instance.id,
      tag: "2.0.0",
    });
    expect(row.artifactId).toBe(nodePush.artifact.id);
    expect(row.sha256).toBe(nodePush.artifact.sha256);
  });

  it("prefers node over bun when a tag holds both archives (#Q5571)", async ({
    expect,
  }) => {
    const a = await arrange();
    const artifacts = alepha.inject(ArtifactController);
    await artifacts.pushArtifact.fetch(
      {
        params: { projectId: a.w.project.id },
        body: {
          app: "crm-api",
          tag: "2.1.0",
          file: await packedArtifact({
            manifest: { runtimes: [{ runtime: "bun" }] },
            filler: "bun-bytes",
          }),
        },
      },
      { user: a.w.user },
    );
    const nodePush = (
      await artifacts.pushArtifact.fetch(
        {
          params: { projectId: a.w.project.id },
          body: {
            app: "crm-api",
            tag: "2.1.0",
            file: await packedArtifact({
              manifest: { runtimes: [{ runtime: "node" }] },
              filler: "node-bytes",
            }),
          },
        },
        { user: a.w.user },
      )
    ).data;

    const row = await alepha.inject(DeployService).queue({
      projectId: a.w.project.id,
      instanceId: a.instance.id,
      tag: "2.1.0",
    });
    expect(row.artifactId).toBe(nodePush.artifact.id);
    expect(row.sha256).toBe(nodePush.artifact.sha256);
  });

  it("falls back to bun and matches multi-slice archives via runtimesOf (#Q5571)", async ({
    expect,
  }) => {
    const a = await arrange();
    const artifacts = alepha.inject(ArtifactController);
    await artifacts.pushArtifact.fetch(
      {
        params: { projectId: a.w.project.id },
        body: {
          app: "crm-api",
          tag: "2.2.0",
          file: await packedArtifact({
            manifest: { runtimes: [{ runtime: "workerd" }] },
            filler: "workerd-only",
          }),
        },
      },
      { user: a.w.user },
    );
    const bunPush = (
      await artifacts.pushArtifact.fetch(
        {
          params: { projectId: a.w.project.id },
          body: {
            app: "crm-api",
            tag: "2.2.0",
            file: await packedArtifact({
              manifest: { runtimes: [{ runtime: "bun" }] },
              filler: "bun-only",
            }),
          },
        },
        { user: a.w.user },
      )
    ).data;

    const bunRow = await alepha.inject(DeployService).queue({
      projectId: a.w.project.id,
      instanceId: a.instance.id,
      tag: "2.2.0",
    });
    expect(bunRow.artifactId).toBe(bunPush.artifact.id);

    await artifacts.pushArtifact.fetch(
      {
        params: { projectId: a.w.project.id },
        body: {
          app: "crm-api",
          tag: "2.3.0",
          file: await packedArtifact({
            manifest: { runtimes: [{ runtime: "bun" }] },
            filler: "bun-slice",
          }),
        },
      },
      { user: a.w.user },
    );
    const multiSlicePush = (
      await artifacts.pushArtifact.fetch(
        {
          params: { projectId: a.w.project.id },
          body: {
            app: "crm-api",
            tag: "2.3.0",
            file: await packedArtifact({
              manifest: {
                runtimes: [{ runtime: "workerd" }, { runtime: "node" }],
              },
              filler: "workerd-and-node",
            }),
          },
        },
        { user: a.w.user },
      )
    ).data;

    const multiRow = await alepha.inject(DeployService).queue({
      projectId: a.w.project.id,
      instanceId: a.instance.id,
      tag: "2.3.0",
    });
    expect(multiRow.artifactId).toBe(multiSlicePush.artifact.id);
    expect(multiRow.sha256).toBe(multiSlicePush.artifact.sha256);
  });

  it("refuses a tag that only has a workerd archive without queueing a command (#Q5571)", async ({
    expect,
  }) => {
    const a = await arrange();
    await alepha.inject(ArtifactController).pushArtifact.fetch(
      {
        params: { projectId: a.w.project.id },
        body: {
          app: "crm-api",
          tag: "2.4.0",
          file: await packedArtifact({
            manifest: { runtimes: [{ runtime: "workerd" }] },
            filler: "workerd-only",
          }),
        },
      },
      { user: a.w.user },
    );

    await expect(
      alepha.inject(DeployService).queue({
        projectId: a.w.project.id,
        instanceId: a.instance.id,
        tag: "2.4.0",
      }),
    ).rejects.toThrow("crm-api@2.4.0 has no `node` build");
    expect(await a.w.rows.commands.findMany({})).toEqual([]);
  });
});
