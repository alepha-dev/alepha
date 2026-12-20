import type { MachineResource } from "../../../../api/schemas/machineResourceSchema.ts";

/**
 * Shared polling bounds and settlement rules for Bay machine upgrades (#Q5724).
 */
export class MachineUpgradeState {
  /**
   * Short polling interval while an upgrade is executing or pending.
   */
  public static readonly POLL_MS = 2_500;

  /**
   * Maximum time to keep polling an upgrade before stopping automatically
   * (matches Bay's 300 s command timeout).
   */
  public static readonly POLL_TIMEOUT_MS = 300_000;

  /**
   * Whether `machine` has settled onto the upgraded Bay version.
   */
  public static isUpgraded(
    machine: Pick<
      MachineResource,
      "version" | "upgradable" | "pendingUpgradeVersion"
    >,
    fromVersion?: string,
    targetVersion?: string,
  ): boolean {
    if (machine.pendingUpgradeVersion) return false;
    if (targetVersion && machine.version === targetVersion) return true;
    return Boolean(
      !machine.upgradable &&
      machine.version &&
      fromVersion &&
      machine.version !== fromVersion,
    );
  }
}
