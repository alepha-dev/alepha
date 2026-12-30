import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { Alepha } from "alepha";
import { afterEach, beforeEach, describe, it } from "vitest";

import { StackController, StackDeployController } from "../src/api/index.ts";
import {
  bootStackSpec,
  createEnvironment,
  createStack,
  lentMachine,
  newUser,
  stackWorld,
} from "./support/stackWorld.ts";

/**
 * What the stack console reads beyond deploys (#Q2696): each service joined
 * with what the machine last reported, volume coverage, and the per-service
 * verbs, which Bay keys on `<stack>.<service>`.
 */
/**
 * The `stacks` part of a machine's inventory, as Bay writes it: one entry per
 * stack environment, keyed `<stack>/<env>`, with its member services.
 */
const stacksPart = {
  list: [
    {
      key: "umami/production",
      revision: 1,
      stopped: false,
      services: [
        {
          service: "db",
          kind: "service",
          state: "running",
          domains: [],
        },
        {
          service: "umami",
          kind: "service",
          state: "running",
          domains: ["analytics.bob.dev"],
        },
      ],
      tcp: [],
      notBackedUp: ["umami-db-data"],
    },
  ],
};

describe("the stack console", () => {
  let alepha: Alepha;

  beforeEach(async () => {
    alepha = await bootStackSpec();
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const arrange = async () => {
    const w = await stackWorld(alepha);
    const machine = await lentMachine(w);
    const stack = await createStack(alepha, w, {
      name: "umami",
      machineId: machine.id,
    });
    const env = await createEnvironment(alepha, w, stack.id, {
      env: "production",
    });
    await alepha.inject(StackController).uploadStackRevision.fetch(
      {
        params: { projectId: w.project.id, stackId: stack.id },
        body: {
          file: new File(
            [
              readFileSync(
                join(
                  import.meta.dirname,
                  "fixtures/bay/compose/accepted/umami/compose.yml",
                ),
              ),
            ],
            "compose.yml",
          ),
        },
      },
      { user: w.user },
    );
    await w.rows.environments.updateById(env.id, { revision: 1 });
    const params = {
      projectId: w.project.id,
      stackId: stack.id,
      environmentId: env.id,
    };
    return { w, machineId: machine.id, stack, env, params };
  };

  it("joins each service with what the machine reported, and says which volumes no backup covers", async ({
    expect,
  }) => {
    const { w, machineId, params } = await arrange();
    const before = (
      await alepha
        .inject(StackDeployController)
        .listStackServices.fetch({ params }, { user: w.user })
    ).data;
    expect(before.services.map((s) => s.name)).toEqual(["db", "umami"]);
    expect(before.volumes).toEqual([{ name: "umami-db-data" }]);

    await w.rows.inventories.create({
      machineId,
      at: new Date().toISOString(),
      data: { stacks: stacksPart },
    });
    const after = (
      await alepha
        .inject(StackDeployController)
        .listStackServices.fetch({ params }, { user: w.user })
    ).data;
    expect(after.services.find((s) => s.name === "umami")).toMatchObject({
      running: true,
      state: "running",
      domains: ["analytics.bob.dev"],
    });
    expect(after.volumes).toEqual([{ name: "umami-db-data", backedUp: false }]);
    expect(after.reportedAt).toBeDefined();
  });

  it("carries each replica of a service the machine runs several of, serving or not", async ({
    expect,
  }) => {
    const { w, machineId, params } = await arrange();
    const replicated = structuredClone(stacksPart);
    Object.assign(replicated.list[0]!.services[1]!, {
      kind: "app",
      state: "degraded",
      replicaCount: 3,
      replicas: [
        { index: 1, healthy: true, restarts: 0 },
        { index: 2, healthy: false, restarts: 4 },
        { index: 3, healthy: true, restarts: 0 },
      ],
    });
    // A Bay from before the list reported a bare count where it goes.
    Object.assign(replicated.list[0]!.services[0]!, { replicas: 2 });
    await w.rows.inventories.create({
      machineId,
      at: new Date().toISOString(),
      data: { stacks: replicated },
    });
    const { services } = (
      await alepha
        .inject(StackDeployController)
        .listStackServices.fetch({ params }, { user: w.user })
    ).data;
    expect(services.find((s) => s.name === "umami")).toMatchObject({
      state: "degraded",
      replicaCount: 3,
      replicas: [
        { index: 1, healthy: true, restarts: 0 },
        { index: 2, healthy: false, restarts: 4 },
        { index: 3, healthy: true, restarts: 0 },
      ],
    });
    expect(services.find((s) => s.name === "db")?.replicas).toBeUndefined();
  });

  it("carries a running service's start, restarts and memory, and leaves them out for a Bay that reports none", async ({
    expect,
  }) => {
    const { w, machineId, params } = await arrange();
    const measured = structuredClone(stacksPart);
    const figures = {
      startedAt: "2026-12-30T10:00:00.123456789Z",
      restarts: 0,
      memoryBytes: 62_914_560,
    };
    Object.assign(measured.list[0]!.services[1]!, figures);
    await w.rows.inventories.create({
      machineId,
      at: new Date().toISOString(),
      data: { stacks: measured },
    });
    const { services } = (
      await alepha
        .inject(StackDeployController)
        .listStackServices.fetch({ params }, { user: w.user })
    ).data;
    expect(services.find((s) => s.name === "umami")).toMatchObject(figures);
    const db = services.find((s) => s.name === "db")!;
    expect(db.memoryBytes).toBeUndefined();
    expect(db.restarts).toBeUndefined();
    expect(db.startedAt).toBeUndefined();
  });

  it("restarts, stops and starts one service by its member name, and refuses one the revision lacks", async ({
    expect,
  }) => {
    const { w, params } = await arrange();
    const controller = alepha.inject(StackDeployController);
    for (const verb of ["restart", "stop", "start"] as const) {
      const { command } = (
        await controller.stackServiceAction.fetch(
          { params: { ...params, service: "db", verb } },
          { user: w.user },
        )
      ).data;
      const row = await w.rows.commands.getOne({
        where: { id: { eq: command } },
      });
      expect([row.kind, row.payload.app, row.payload.environment]).toEqual([
        verb,
        "umami.db",
        "production",
      ]);
    }
    await expect(
      controller.stackServiceAction.fetch(
        { params: { ...params, service: "nope", verb: "restart" } },
        { user: w.user },
      ),
    ).rejects.toThrow("has no service nope");
    const stranger = await newUser(alepha);
    await expect(
      controller.stackServiceAction.fetch(
        { params: { ...params, service: "db", verb: "restart" } },
        { user: stranger },
      ),
    ).rejects.toThrow();
  });
});
