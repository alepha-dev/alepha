/**
 * What points at a host from a module that is not core (#E166, folio
 * #F1537). Hosts are core's and deploying is Ship's, so core's host services
 * ask here instead of reading Ship's tables:
 *
 * - **references**: the names of the resources that deploy to a host
 *   (`acme/production`, `stack (stack)`, `stack/env (stack)`), which
 *   `HostService.assertUnreferenced` refuses a delete or a detach over.
 *   Optionally scoped to one project, for a detach.
 * - **tracked apps**: the copies Lore expects on a host, which the
 *   inventory reconciles against what the machine reports.
 * - **pins** (#Q4652): what names a host, by slug or id, in a project and must let
 *   go of it once the project can no longer reach it (a loan withdrawn, the
 *   host deleted or moved out). Prompts register here: a prompt pinned to a
 *   host it lost is unpinned, so its runs go to the default Agent host
 *   instead of failing on every trigger.
 * - **pin renames** (#Q4677): the same pins, told that the host they name by
 *   slug was renamed, so they follow it to its new slug instead of naming
 *   a host the project no longer has.
 *
 * All answer empty with nothing registered: a Lore without Ship has no
 * deploy target to protect and no copy to expect.
 */
export class HostUsageRegistry {
  protected readonly referenceReaders: HostReferenceReader[] = [];
  protected readonly trackedReaders: HostTrackedAppReader[] = [];
  protected readonly pinReleasers: HostPinReleaser[] = [];
  protected readonly pinRenamers: HostPinRenamer[] = [];

  public registerReferences(reader: HostReferenceReader): void {
    this.referenceReaders.push(reader);
  }

  public registerTrackedApps(reader: HostTrackedAppReader): void {
    this.trackedReaders.push(reader);
  }

  public registerPins(releaser: HostPinReleaser): void {
    this.pinReleasers.push(releaser);
  }

  public registerPinRenames(renamer: HostPinRenamer): void {
    this.pinRenamers.push(renamer);
  }

  /**
   * Repoints every pin in this project naming the host by its old slug to
   * its new one (#Q4677). The names of what was repointed, in registration
   * order. Called by `HostService.rename`.
   */
  public async renamePins(
    from: string,
    to: string,
    projectId: number,
  ): Promise<string[]> {
    const renamed: string[] = [];
    for (const renamer of this.pinRenamers) {
      renamed.push(...(await renamer(from, to, projectId)));
    }
    return renamed;
  }

  /**
   * Lets go of every pin in this project holding one of these values (the
   * host's id, and its slug unless another host of the project answers to
   * it), the project having lost the host. The names of what was unpinned,
   * in registration order. Called by `HostService.releasePins`.
   */
  public async releasePins(
    values: string[],
    projectId: number,
  ): Promise<string[]> {
    const released: string[] = [];
    for (const releaser of this.pinReleasers) {
      released.push(...(await releaser(values, projectId)));
    }
    return released;
  }

  /**
   * Every resource naming this host, in registration order.
   */
  public async references(
    hostId: string,
    projectId?: number,
  ): Promise<string[]> {
    const named = await Promise.all(
      this.referenceReaders.map((reader) => reader(hostId, projectId)),
    );
    return named.flat();
  }

  /**
   * The copies Lore tracks on this host.
   */
  public async trackedApps(hostId: string): Promise<HostTrackedApp[]> {
    const tracked = await Promise.all(
      this.trackedReaders.map((reader) => reader(hostId)),
    );
    return tracked.flat();
  }
}

export type HostReferenceReader = (
  hostId: string,
  projectId?: number,
) => Promise<string[]>;

export type HostPinReleaser = (
  values: string[],
  projectId: number,
) => Promise<string[]>;

export type HostPinRenamer = (
  from: string,
  to: string,
  projectId: number,
) => Promise<string[]>;

export type HostTrackedAppReader = (
  hostId: string,
) => Promise<HostTrackedApp[]>;

export interface HostTrackedApp {
  id: string;
  app: string;
  env: string;
  projectId: number;
}
