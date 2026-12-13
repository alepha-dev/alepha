import { BadRequestError } from "alepha/server";

import type { Machine } from "../entities/machines.ts";

/**
 * Reads, for a machine, the resources that name it: app instances and stacks
 * (registered by `@lore/ship`), jobs (registered here). A machine is never
 * deleted from under one of them.
 */
export type MachineReferenceReader = (machineId: string) => Promise<string[]>;

/**
 * Creates (or finds again) a machine's Cloudflare Tunnel through an Account
 * and answers the token its replicas run with: registered by `@lore/ship`,
 * which holds the Cloudflare API.
 */
export type MachineIngressProvisioner = (
  machine: Machine,
  accountId: string,
) => Promise<{ tunnelId: string; tunnelToken: string }>;

/**
 * What names a machine, from every package that keeps a `machine_id`: core
 * cannot read Ship's tables, so each package registers its own reader.
 */
export class MachineUsageRegistry {
  protected readonly readers: MachineReferenceReader[] = [];
  protected provisioner?: MachineIngressProvisioner;

  public registerReferences(reader: MachineReferenceReader): void {
    this.readers.push(reader);
  }

  /** Every resource naming this machine, in registration order. */
  public async references(machineId: string): Promise<string[]> {
    const named = await Promise.all(
      this.readers.map((reader) => reader(machineId)),
    );
    return named.flat();
  }

  public registerIngressProvisioner(
    provisioner: MachineIngressProvisioner,
  ): void {
    this.provisioner = provisioner;
  }

  /** The tunnel a cloudflare ingress through `accountId` runs. */
  public async provisionIngress(
    machine: Machine,
    accountId: string,
  ): Promise<{ tunnelId: string; tunnelToken: string }> {
    if (!this.provisioner) {
      throw new BadRequestError(
        "This Lore cannot create a Cloudflare Tunnel: its Ship module is not loaded",
      );
    }
    return this.provisioner(machine, accountId);
  }
}
