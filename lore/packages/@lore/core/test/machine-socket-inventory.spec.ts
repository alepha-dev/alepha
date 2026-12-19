import { $hook, Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, describe, it } from "vitest";

import { MachineSocketController } from "../src/api/controllers/MachineSocketController.ts";
import { machineInventories } from "../src/api/entities/machineInventories.ts";
import { LoreCoreApi } from "../src/api/index.ts";
import { CoreTestEntities } from "../src/testing/entities.ts";
import { createTestMachine } from "../src/testing/machines.ts";

class InventoryHookProbe {
  public readonly inventories = $repository(machineInventories);
  public readonly events: Array<{ machineId: string }> = [];

  protected readonly onInventory = $hook({
    on: "machine:inventory",
    handler: (payload) => {
      this.events.push(payload);
    },
  });
}

describe("MachineSocketController inventory hook (#Q5628)", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  it("persists inventory and emits machine:inventory when an inventory frame arrives", async ({
    expect,
  }) => {
    alepha = Alepha.create({
      env: {
        LOG_LEVEL: "error",
        SERVER_PORT: 0,
        DATABASE_URL: ":memory:",
        APP_SECRET: "a-strong-secret-for-machine-socket-inventory-spec",
      },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(LoreCoreApi);
    alepha.inject(CoreTestEntities);
    const probe = alepha.inject(InventoryHookProbe);
    await alepha.start();

    const machine = await createTestMachine(alepha, {
      slug: "inv-hook-box",
      runners: false,
    });
    const controller = alepha.inject(MachineSocketController);

    await controller.socket.options.handler({
      connectionId: "conn-1",
      roomId: machine.id,
      message: {
        type: "inventory",
        at: new Date().toISOString(),
        data: {
          runners: {
            lanes: { write: 1, read: 1, chat: 1 },
            running: [],
            tools: [],
          },
        },
      },
      reply: async () => {},
    });

    expect(probe.events).toEqual([{ machineId: machine.id }]);
    const stored = await probe.inventories.findOne({
      where: { machineId: { eq: machine.id } },
    });
    expect(stored?.data?.runners).toBeTruthy();
  });
});
