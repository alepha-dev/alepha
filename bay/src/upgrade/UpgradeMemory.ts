import { $inject } from "alepha";

import { StateStore } from "../config/StateStore.ts";

/** Where an upgrade stands, and where one failed. */
export type UpgradeStep = "install" | "handoff" | "restart";

/**
 * What a machine remembers of its upgrades, so an automatic one never sends
 * it the same bad version twice (#Q6578), in `state.json`.
 *
 * One version is skipped at a time, which is enough: an automatic upgrade
 * always goes for the newest, and a newer one than the skipped is tried.
 * Somebody asking for the skipped version still gets it.
 *
 * A Bay linked to Lore keeps it too, and Lore decides from its own copy.
 */
export class UpgradeMemory {
  /** An install fails for reasons of the moment (npm down): tried again. */
  public static readonly MAX_INSTALL_FAILURES = 3;

  protected readonly state = $inject(StateStore);

  public async failed(version: string, step: UpgradeStep): Promise<void> {
    await this.state.update((state) => {
      const memory = state.autoUpgrade;
      if (step === "install") {
        const before = memory.installFailures;
        const count = before?.version === version ? before.count + 1 : 1;
        memory.installFailures = { version, count };
        if (count < UpgradeMemory.MAX_INSTALL_FAILURES) return;
      }
      memory.installFailures = undefined;
      memory.skipped = { version, reason: "failed" };
    });
  }

  /**
   * Read what the previous run left, once, as Bay starts at `running`: an
   * upgrade that did not come up, or a rollback by hand (this version is
   * lower than the one last seen running).
   */
  public async started(running: string): Promise<void> {
    await this.state.update((state) => {
      const memory = state.autoUpgrade;
      const upgrade = state.upgrade;
      if (upgrade && upgrade.to !== running) {
        memory.skipped = { version: upgrade.to, reason: "failed" };
      } else if (memory.ran && Bun.semver.order(running, memory.ran) < 0) {
        memory.skipped = { version: memory.ran, reason: "rolled-back" };
      }
      if (
        memory.skipped &&
        Bun.semver.order(running, memory.skipped.version) >= 0
      ) {
        memory.skipped = undefined;
      }
      if (
        memory.installFailures &&
        Bun.semver.order(running, memory.installFailures.version) >= 0
      ) {
        memory.installFailures = undefined;
      }
      memory.ran = running;
    });
  }

  public skips(version: string): boolean {
    return this.state.current.autoUpgrade.skipped?.version === version;
  }
}
