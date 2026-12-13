import { $inject, Alepha } from "alepha";

import type { MachineServerFrame } from "../../machine/schemas/machineFrameSchemas.ts";
import { MachineSocketController } from "../controllers/MachineSocketController.ts";
import type { Machine } from "../entities/machines.ts";

/**
 * How a frame reaches a machine: its room on `/ws/machines`. `false` when
 * the machine holds no link, and the frame waits for its next `hello`.
 */
export class MachineCommandTransport {
  protected readonly alepha = $inject(Alepha);

  async push(machine: Machine, frame: MachineServerFrame): Promise<boolean> {
    if (!machine.connectedAt || machine.disconnectedAt) {
      return false;
    }
    const controller = this.alepha.inject(MachineSocketController);
    await controller.socket.emit({ roomId: machine.id, message: frame });
    return true;
  }
}
