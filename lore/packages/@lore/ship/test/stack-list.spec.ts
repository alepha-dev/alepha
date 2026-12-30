import type { Alepha } from "alepha";
import { DatabaseProvider } from "alepha/orm";
import { afterEach, beforeEach, describe, it } from "vitest";

import { StackController, StackDeployController } from "../src/api/index.ts";
import {
  bootStackSpec,
  createEnvironment,
  createStack,
  lentMachine,
  type StackWorld,
  stackWorld,
} from "./support/stackWorld.ts";

/**
 * What the Stacks list says of each environment without a read per row: its
 * last deploy, which services run, and where it answers.
 */
const COMPOSE = [
  "services:",
  "  web:",
  "    image: nginx",
  "    x-lore: { routes: ['@'] }",
  "  db:",
  "    image: postgres:17-alpine",
].join("\n");

describe("the stack list", () => {
  let alepha: Alepha;

  beforeEach(async () => {
    alepha = await bootStackSpec();
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const list = async (w: StackWorld) =>
    (
      await alepha
        .inject(StackController)
        .listStacks.fetch(
          { params: { projectId: w.project.id } },
          { user: w.user },
        )
    ).data.items;

  /** A stack with one uploaded revision, and an environment that runs it. */
  const deployed = async (w: StackWorld, name: string, machineId: string) => {
    const stack = await createStack(alepha, w, { name, machineId });
    const env = await createEnvironment(alepha, w, stack.id, {
      env: "production",
    });
    await alepha.inject(StackController).uploadStackRevision.fetch(
      {
        params: { projectId: w.project.id, stackId: stack.id },
        body: { file: new File([COMPOSE], "compose.yml") },
      },
      { user: w.user },
    );
    await w.rows.environments.updateById(env.id, { revision: 1 });
    return { stack, env };
  };

  const deployRow = async (
    w: StackWorld,
    environmentId: string,
    machineId: string,
    patch: {
      revision: number;
      status: "queued" | "running" | "succeeded" | "failed";
      createdAt: string;
    },
  ) =>
    await w.rows.stackDeployments.create({
      projectId: w.project.id,
      environmentId,
      revisionId: crypto.randomUUID(),
      sha256: "a".repeat(64),
      hostId: machineId,
      commandId: crypto.randomUUID(),
      ...patch,
    });

  const report = (name: string, services: Record<string, unknown>[]) => ({
    key: `${name}/production`,
    revision: 1,
    stopped: false,
    tcp: [],
    services,
  });

  it("answers the last deploy, which services run and the addresses, a new route pending", async ({
    expect,
  }) => {
    const w = await stackWorld(alepha);
    const machine = await lentMachine(w);
    const { stack, env } = await deployed(w, "crm", machine.id);
    const controller = alepha.inject(StackController);
    const params = {
      projectId: w.project.id,
      stackId: stack.id,
      environmentId: env.id,
    };
    for (const domain of ["crm.example.com", "new.example.com"]) {
      await controller.addStackRoute.fetch(
        { params, body: { service: "web", domain } },
        { user: w.user },
      );
    }

    // No report yet: nothing is claimed of what runs, or of what is served.
    const [before] = (await list(w))[0]!.environments;
    expect(before!.serviceStates).toBeUndefined();
    expect(before!.lastDeploy).toBeUndefined();
    expect(before!.addresses).toEqual([
      { domain: "crm.example.com", service: "web" },
      { domain: "new.example.com", service: "web" },
    ]);

    await deployRow(w, env.id, machine.id, {
      revision: 1,
      status: "succeeded",
      createdAt: "2026-12-01T10:00:00.000Z",
    });
    const failed = await deployRow(w, env.id, machine.id, {
      revision: 1,
      status: "failed",
      createdAt: "2026-12-02T10:00:00.000Z",
    });
    await w.rows.inventories.create({
      machineId: machine.id,
      at: new Date().toISOString(),
      data: {
        stacks: {
          list: [
            report("crm", [
              {
                service: "web",
                kind: "service",
                state: "running",
                domains: ["crm.example.com", "crm.box.example.app"],
              },
              { service: "db", kind: "service", state: "exited", domains: [] },
            ]),
          ],
        },
      },
    });

    const [environment] = (await list(w))[0]!.environments;
    expect(environment!.lastDeploy).toMatchObject({
      id: failed.id,
      revision: 1,
      status: "failed",
    });
    expect(environment!.serviceStates).toEqual([
      { name: "db", running: false },
      { name: "web", running: true },
    ]);
    expect(environment!.addresses).toEqual([
      { domain: "crm.example.com", service: "web" },
      { domain: "new.example.com", service: "web", pending: true },
      { domain: "crm.box.example.app", service: "web" },
    ]);
  });

  it("reads as much for one stack as for four", async ({ expect }) => {
    const w = await stackWorld(alepha);
    const machine = await lentMachine(w);
    const statements: string[] = [];
    const database = alepha.inject(DatabaseProvider) as unknown as {
      measured: (
        fn: () => Promise<unknown>,
        site?: { op: string; table: string; cached?: boolean },
      ) => Promise<unknown>;
    };
    const measured = database.measured.bind(database);
    database.measured = async (fn, site) => {
      try {
        return await measured(fn, site);
      } finally {
        if (!site?.cached) statements.push(`${site?.op} ${site?.table}`);
      }
    };
    const count = async () => {
      statements.length = 0;
      await list(w);
      return statements.filter((s) => / (stack|machine)/.test(s)).toSorted();
    };
    const add = async (name: string) => {
      const { env } = await deployed(w, name, machine.id);
      await deployRow(w, env.id, machine.id, {
        revision: 1,
        status: "succeeded",
        createdAt: "2026-12-01T10:00:00.000Z",
      });
    };

    await add("one");
    const one = await count();
    expect(one.length).toBeGreaterThan(0);
    for (const name of ["two", "three", "four"]) await add(name);
    expect(await count()).toEqual(one);
  });

  it("names the live deploy and every deployed revision, past the 50 it lists", async ({
    expect,
  }) => {
    const w = await stackWorld(alepha);
    const machine = await lentMachine(w);
    const { stack, env } = await deployed(w, "crm", machine.id);
    const at = (minute: number) =>
      new Date(Date.UTC(2026, 11, 1, 0, minute)).toISOString();
    await deployRow(w, env.id, machine.id, {
      revision: 1,
      status: "succeeded",
      createdAt: at(0),
    });
    const live = await deployRow(w, env.id, machine.id, {
      revision: 3,
      status: "succeeded",
      createdAt: at(1),
    });
    for (let i = 0; i < 51; i++) {
      await deployRow(w, env.id, machine.id, {
        revision: 4,
        status: "failed",
        createdAt: at(10 + i),
      });
    }
    const { data } = await alepha
      .inject(StackDeployController)
      .listStackDeployments.fetch(
        {
          params: {
            projectId: w.project.id,
            stackId: stack.id,
            environmentId: env.id,
          },
        },
        { user: w.user },
      );
    expect(data.items).toHaveLength(50);
    expect(data.items.some((d) => d.id === live.id)).toBe(false);
    expect(data.live).toBe(live.id);
    expect(data.deployedRevisions).toEqual([4, 3, 1]);
  });
});
