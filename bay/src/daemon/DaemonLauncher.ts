import { $inject, Alepha } from "alepha";
import { AlephaServerLinksClient } from "alepha/server/links";

import { StateStore } from "../config/StateStore.ts";
import { BayPaths } from "../core/BayPaths.ts";
import { Handoff } from "../upgrade/Handoff.ts";
import { AlephaBayDaemon } from "./AlephaBayDaemon.ts";
import { BayDaemon } from "./BayDaemon.ts";

/**
 * Boots a fresh Alepha container holding `AlephaServerLinksClient` and
 * `AlephaBayDaemon` for `bay start --foreground`, keeping daemon services out
 * of the CLI container for every other `bay` command.
 */
export class DaemonLauncher {
  protected readonly alepha = $inject(Alepha);

  /**
   * Optional hook to register extra services (e.g. a handoff test fixture's
   * `overlap` part) into the nested daemon container before `start()`.
   */
  public configure?: (daemonAlepha: Alepha) => void;

  public async runForeground(user?: boolean): Promise<void> {
    const daemonAlepha = Alepha.create({
      env: {
        ...this.alepha.env,
        APP_NAME: "BAY",
        CLI_NAME: "bay",
      },
    });
    daemonAlepha.with(AlephaServerLinksClient);
    daemonAlepha.with(AlephaBayDaemon);
    this.configure?.(daemonAlepha);

    await daemonAlepha.start();
    try {
      const paths = daemonAlepha.inject(BayPaths).resolve(user);
      const daemon = daemonAlepha.inject(BayDaemon);
      const handoff = daemonAlepha.inject(Handoff);
      const state = daemonAlepha.inject(StateStore);

      const from = handoff.predecessor();
      if (from === undefined) {
        await daemon.run(paths);
        return;
      }
      // Started by a handoff: no state write until the predecessor left.
      state.freeze();
      await daemon.run(paths, {
        takeOver: (resolved) => handoff.takeOver(resolved, from),
      });
    } finally {
      await daemonAlepha.stop();
    }
  }
}
