import { BadRequestError } from "alepha/server";

import type { Machine } from "../entities/machines.ts";

/**
 * Reads, for a machine, the resources that name it: app instances and stacks
 * (registered by `@lore/ship`), jobs (registered here). A machine is never
 * deleted from under one of them, and with a `projectId` only that project's
 * count: its loan is not taken back from under them either.
 */
export type MachineReferenceReader = (
  machineId: string,
  projectId?: number,
) => Promise<string[]>;

/**
 * Lets go of a project's pins holding one of these values (the machine's id,
 * or its slug), the project having lost the machine.
 */
export type MachinePinReleaser = (
  values: string[],
  projectId: number,
) => Promise<void>;

/** Repoints a project's pins from a machine's old slug to its new one. */
export type MachinePinRenamer = (
  from: string,
  to: string,
  projectId: number,
) => Promise<void>;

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
 * What names a machine, from every package that keeps a `machine_id` or its
 * slug: core cannot read their tables, so each package registers its own
 * reader and pins.
 */
export class MachineUsageRegistry {
  protected readonly readers: MachineReferenceReader[] = [];
  protected readonly releasers: MachinePinReleaser[] = [];
  protected readonly renamers: MachinePinRenamer[] = [];
  protected provisioner?: MachineIngressProvisioner;

  public registerReferences(reader: MachineReferenceReader): void {
    this.readers.push(reader);
  }

  public registerPins(releaser: MachinePinReleaser): void {
    this.releasers.push(releaser);
  }

  public registerPinRenames(renamer: MachinePinRenamer): void {
    this.renamers.push(renamer);
  }

  /** Every resource naming this machine, in registration order. */
  public async references(
    machineId: string,
    projectId?: number,
  ): Promise<string[]> {
    const named = await Promise.all(
      this.readers.map((reader) => reader(machineId, projectId)),
    );
    return named.flat();
  }

  public async releasePins(values: string[], projectId: number): Promise<void> {
    for (const releaser of this.releasers) {
      await releaser(values, projectId);
    }
  }

  public async renamePins(
    from: string,
    to: string,
    projectId: number,
  ): Promise<void> {
    for (const renamer of this.renamers) {
      await renamer(from, to, projectId);
    }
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
