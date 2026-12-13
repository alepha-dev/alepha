/**
 * Reads, for a machine, the resources that name it: app instances and stacks
 * (registered by `@lore/ship`), jobs (registered here). A machine is never
 * deleted from under one of them.
 */
export type MachineReferenceReader = (machineId: string) => Promise<string[]>;

/**
 * What names a machine, from every package that keeps a `machine_id`: core
 * cannot read Ship's tables, so each package registers its own reader.
 */
export class MachineUsageRegistry {
  protected readonly readers: MachineReferenceReader[] = [];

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
}
