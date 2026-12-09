import { AlephaError } from "alepha";

import type { Host } from "../entities/hosts.ts";
import type { HostFrontDoorAckFrame } from "../schemas/hostFrontDoorSchemas.ts";

/**
 * What a `cloudflare` front door does at Cloudflare (#E200, #Q4859), told to
 * core by Ship: core owns the host, the socket and its frames; Ship owns the
 * Cloudflare API. Same split as `HostTypeRegistry`.
 *
 * With nothing registered (Ship absent), a host's front door has no
 * Cloudflare side: deleting the host removes the row alone, and an ack is
 * recorded on the row and nothing more.
 */
export interface HostFrontDoorBehaviour {
  /**
   * Called before a host whose front door is `cloudflare` is deleted: the
   * DNS records Lore owns for it, then its tunnel. A failure refuses the
   * delete, with Cloudflare's words.
   */
  teardown(host: Host): Promise<void>;
  /**
   * Called once the machine acknowledged a tunnel token: a rotation's old
   * connections are deleted here, once the replicas run on the new one.
   */
  acknowledged(host: Host, ack: HostFrontDoorAckFrame): Promise<void>;
}

export class HostFrontDoorRegistry {
  protected behaviour?: HostFrontDoorBehaviour;

  public register(behaviour: HostFrontDoorBehaviour): void {
    if (this.behaviour) {
      throw new AlephaError("The front door already has a behaviour");
    }
    this.behaviour = behaviour;
  }

  public async teardown(host: Host): Promise<void> {
    if (host.frontDoor !== "cloudflare") {
      return;
    }
    await this.behaviour?.teardown(host);
  }

  public async acknowledged(
    host: Host,
    ack: HostFrontDoorAckFrame,
  ): Promise<void> {
    await this.behaviour?.acknowledged(host, ack);
  }
}
