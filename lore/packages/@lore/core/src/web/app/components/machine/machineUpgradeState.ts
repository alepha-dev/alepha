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
   * The version a machine that upgrades itself is not sent again, and why.
   * Undefined once it runs that version: nothing is skipped any more.
   */
  public static skipped(
    machine: Pick<
      MachineResource,
      "version" | "upgradeAuto" | "upgradeSkipped"
    >,
  ): MachineResource["upgradeSkipped"] {
    if (!machine.upgradeAuto) return undefined;
    return machine.upgradeSkipped?.version === machine.version
      ? undefined
      : machine.upgradeSkipped;
  }

  /**
   * Whether the upgrade button is offered: a newer Bay to install, and no
   * upgrade somebody asked for already waiting. An automatic one that waits
   * is taken over by the button (#Q6580).
   */
  public static offered(
    machine: Pick<
      MachineResource,
      "upgradable" | "pendingUpgradeVersion" | "pendingUpgradeAuto"
    >,
  ): boolean {
    return (
      machine.upgradable &&
      (!machine.pendingUpgradeVersion || machine.pendingUpgradeAuto === true)
    );
  }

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
