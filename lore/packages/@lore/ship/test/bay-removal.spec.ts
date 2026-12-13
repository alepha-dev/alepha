import { readFileSync } from "node:fs";
import { join } from "node:path";

import { MachineCommandService } from "@lore/core/api";
import type { Alepha } from "alepha";
import { BadRequestError, NotFoundError } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { AppController, StackDeployController } from "../src/api/index.ts";
import {
  bootStackSpec,
  createEnvironment,
  createInstance,
  createStack,
  lentMachine,
  type StackWorld,
  stackWorld,
} from "./support/stackWorld.ts";

/**
 * Undeploying from a Bay (#Q3153, folio #F1455 of the Alepha project).
 *
 * `remove` and `stack-remove` are aimed at the name the copy was deployed
 * under and carry no purge: the payloads Lore queues have exactly the fields
 * of the wire fixtures, which have none for one. A copy still running on its
 * Bay cannot be forgotten without `forget`, or it would keep serving with
 * nothing in Lore able to remove it.
 */
describe("Undeploying from a Bay", () => {
  let alepha: Alepha;

  beforeEach(async () => {
    alepha = await bootStackSpec();
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const fixture = (dir: string, name: string) =>
    JSON.parse(
      readFileSync(
        join(import.meta.dirname, "fixtures/bay", dir, name),
        "utf8",
      ),
    ) as Record<string, unknown>;

  /** The fields a wire fixture's frame carries beside its envelope. */
  const fields = (dir: string, name: string) => {
    const {
      type: _type,
      id: _id,
      kind: _kind,
      ...payload
    } = fixture(dir, name);
    return Object.keys(payload).sort();
  };

  /** A copy pointed at a lent machine and deployed there once. */
  const deployed = async () => {
    const w = await stackWorld(alepha);
    const machine = await lentMachine(w);
    const instance = await createInstance(alepha, w, "shop", "staging");
    const machineApp = `p${w.project.id}-shop`;
    await w.rows.instances.updateById(instance.id, {
      machineId: machine.id,
      resourceName: `${machineApp}-staging`,
      resourceHostId: machine.id,
    });
    return { w, machine, instance, machineApp };
  };

  const params = (w: StackWorld) => ({
    projectId: w.project.id,
    app: "shop",
    env: "staging",
  });

  const destroy = (w: StackWorld, confirm = "shop/staging") =>
    alepha
      .inject(AppController)
      .destroyAppResources({ params: params(w), body: { confirm } }, {
        user: w.user,
      } as never);

  /** The machine's `apps` inventory part, as Bay reports it. */
  const report = async (
    w: StackWorld,
    machine: { id: string },
    apps: string[],
  ) => {
    await w.rows.inventories.create({
      machineId: machine.id,
      at: new Date().toISOString(),
      data: {
        apps: {
          list: apps.map((name) => ({
            name,
            env: "staging",
            state: "running",
          })),
        },
      },
    });
  };

  describe("a copy", () => {
    it("queues a remove under the machine's name, shaped like Bay's fixture", async ({
      expect,
    }) => {
      const { w, machineApp } = await deployed();

      const result = await destroy(w);

      expect(result.removed).toEqual([]);
      expect(result.kept).toEqual(["database", "uploads", ".env"]);
      const command = result.removal?.command;
      expect(command?.kind).toBe("remove");
      expect(command?.payload).toEqual({
        app: machineApp,
        environment: "staging",
      });
      const frame = alepha
        .inject(MachineCommandService)
        .frameOf(command as never);
      expect(Object.keys(frame.payload).sort()).toEqual(
        fields("wire-v1", "command-remove.json"),
      );

      const read = await alepha
        .inject(AppController)
        .getAppRemoval(
          { params: { ...params(w), commandId: command?.id as string } },
          {
            user: w.user,
          } as never,
        );
      expect(read.id).toBe(command?.id);
    });

    it("refuses a confirmation that does not name the copy", async ({
      expect,
    }) => {
      const { w } = await deployed();
      await expect(destroy(w, "shop/production")).rejects.toThrow(
        BadRequestError,
      );
    });

    it("refuses a copy that never deployed to its Bay", async ({ expect }) => {
      const { w, instance } = await deployed();
      await w.rows.instances.updateById(instance.id, {
        resourceName: null as never,
      });
      await expect(destroy(w)).rejects.toThrow(/not been deployed/);
    });

    it("refuses a stack member: it goes with its stack environment", async ({
      expect,
    }) => {
      const { w, machine, instance } = await deployed();
      const stack = await createStack(alepha, w, { machineId: machine.id });
      const environment = await createEnvironment(alepha, w, stack.id, {
        env: "staging",
      });
      await w.rows.instances.updateById(instance.id, {
        stackEnvironmentId: environment.id,
      });
      await expect(destroy(w)).rejects.toThrow(/stack/);
    });

    it("does not let another project read its removal", async ({ expect }) => {
      const { w } = await deployed();
      const result = await destroy(w);
      const other = await deployed();
      await expect(
        alepha.inject(AppController).getAppRemoval(
          {
            params: {
              ...params(other.w),
              commandId: result.removal?.command.id as string,
            },
          },
          { user: other.w.user } as never,
        ),
      ).rejects.toThrow(NotFoundError);
    });
  });

  describe("forgetting a copy", () => {
    const remove = (w: StackWorld, forget?: boolean) =>
      alepha
        .inject(AppController)
        .deleteApp({ params: params(w), body: forget ? { forget } : {} }, {
          user: w.user,
        } as never);

    it("is refused while the machine still reports it, and pointed at destroy", async ({
      expect,
    }) => {
      const { w, machine, machineApp } = await deployed();
      await report(w, machine, [machineApp]);
      await expect(remove(w)).rejects.toThrow(/lore apps destroy/);
    });

    it("is refused before the machine has reported anything", async ({
      expect,
    }) => {
      const { w } = await deployed();
      await expect(remove(w)).rejects.toThrow(/still runs on its machine/);
    });

    it("goes through once the machine no longer reports it", async ({
      expect,
    }) => {
      const { w, machine } = await deployed();
      await report(w, machine, ["someone-else"]);
      expect((await remove(w)).ok).toBe(true);
    });

    it("goes through with forget, for a machine that is gone", async ({
      expect,
    }) => {
      const { w, machine, machineApp } = await deployed();
      await report(w, machine, [machineApp]);
      expect((await remove(w, true)).ok).toBe(true);
    });
  });

  describe("a stack environment", () => {
    const arrange = async () => {
      const w = await stackWorld(alepha);
      const machine = await lentMachine(w);
      const stack = await createStack(alepha, w, {
        name: "umami",
        machineId: machine.id,
      });
      const environment = await createEnvironment(alepha, w, stack.id, {
        env: "production",
      });
      const target = {
        projectId: w.project.id,
        stackId: stack.id,
        environmentId: environment.id,
      };
      return { w, machine, stack, environment, target };
    };

    const removeEnv = (w: StackWorld, target: Record<string, unknown>) =>
      alepha
        .inject(StackDeployController)
        .removeStackEnvironment({ params: target as never }, {
          user: w.user,
        } as never);

    it("never deployed, queues nothing", async ({ expect }) => {
      const { w, target } = await arrange();
      expect(await removeEnv(w, target)).toEqual({});
    });

    it("deployed, queues a stack-remove shaped like Bay's fixture", async ({
      expect,
    }) => {
      const { w, environment, target, machine } = await arrange();
      await w.rows.environments.updateById(environment.id, { revision: 1 });

      const queued = await removeEnv(w, target);

      expect(queued.host).toBe(machine.slug);
      expect(queued.command?.kind).toBe("stack-remove");
      expect(queued.command?.payload).toEqual({
        app: "",
        environment: "production",
        stack: "umami",
      });
      const frame = alepha
        .inject(MachineCommandService)
        .frameOf(queued.command as never);
      expect(Object.keys(frame.payload).sort()).toEqual(
        fields("wire-v2", "command-stack-remove.json"),
      );

      const read = await alepha.inject(StackDeployController).getStackRemoval(
        {
          params: { ...target, commandId: queued.command?.id as string },
        } as never,
        { user: w.user } as never,
      );
      expect(read.id).toBe(queued.command?.id);
    });
  });
});
