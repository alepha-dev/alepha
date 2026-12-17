import { $inject, Alepha, AlephaError, z } from "alepha";
import { $command } from "alepha/command";
import { AlephaServerLinksClient } from "alepha/server/links";
import { BunShellProvider, ShellProvider } from "alepha/system";

import { StateStore } from "../config/StateStore.ts";
import { ControlClient } from "../control/ControlClient.ts";
import { BayPaths } from "../core/BayPaths.ts";
import { ServiceManager } from "../core/ServiceManager.ts";
import { BayDaemon } from "../daemon/BayDaemon.ts";
import { userFlag } from "../helpers/flags.ts";
import { AlephaBayDaemon } from "../modules/AlephaBayDaemon.ts";
import { Handoff } from "../upgrade/Handoff.ts";

/**
 * `bay start`, `stop` and `restart`.
 *
 * `--foreground` boots a dedicated daemon container (`AlephaBayDaemon`) in
 * this process, which is what the service unit runs and how Bay is tried
 * (`bunx @alepha/bay start --user --foreground`). Without it, these drive the
 * service the installer wrote.
 */
export class LifecycleCommand {
  protected readonly paths = $inject(BayPaths);
  protected readonly services = $inject(ServiceManager);
  protected readonly control = $inject(ControlClient);

  /** Optional hook for test fixtures to register extra parts on the daemon container. */
  public onDaemon?: (alepha: Alepha) => void;

  public readonly start = $command({
    name: "start",
    description:
      "Start Bay (as a service, or in this process with --foreground)",
    flags: z.object({
      user: userFlag("The user-mode Bay, even as root"),
      foreground: z
        .boolean()
        .describe("Run the daemon in this process until stopped")
        .optional(),
    }),
    handler: async ({ flags }) => {
      if (flags.foreground) {
        const daemonContainer = Alepha.create({
          env: {
            APP_NAME: "BAY",
            CLI_NAME: "bay",
            LOG_FORMAT: (process.env.LOG_FORMAT ?? "cli") as any,
            LOG_LEVEL: process.env.LOG_LEVEL ?? "alepha.core:warn,info",
          },
        })
          .with({ provide: ShellProvider, use: BunShellProvider })
          .with(AlephaServerLinksClient)
          .with(AlephaBayDaemon);
        this.onDaemon?.(daemonContainer);
        await daemonContainer.start();
        const daemon = daemonContainer.inject(BayDaemon);
        const handoff = daemonContainer.inject(Handoff);
        const state = daemonContainer.inject(StateStore);
        const paths = daemonContainer.inject(BayPaths).resolve(flags.user);
        const from = handoff.predecessor();
        try {
          if (from === undefined) {
            await daemon.run(paths);
            return;
          }
          // Started by a handoff: no state write until the predecessor left.
          state.freeze();
          await daemon.run(paths, {
            takeOver: (p) => handoff.takeOver(p, from),
          });
        } finally {
          await daemonContainer.stop();
        }
        return;
      }
      await this.service("start", flags.user);
    },
  });

  public readonly stop = $command({
    name: "stop",
    description: "Stop the Bay service (or a Bay started with --foreground)",
    flags: z.object({ user: userFlag("The user-mode Bay, even as root") }),
    handler: async ({ flags }) => {
      const paths = this.paths.resolve(flags.user);
      if (
        !this.services.installed(paths.mode) &&
        (await this.control.alive(paths.socket))
      ) {
        // No service: a foreground Bay, stopped over its socket.
        await this.control.request(paths.socket, "POST", "/v1/stop");
        return;
      }
      await this.service("stop", flags.user);
    },
  });

  public readonly restart = $command({
    name: "restart",
    description: "Restart the Bay service",
    flags: z.object({ user: userFlag("The user-mode Bay, even as root") }),
    handler: async ({ flags }) => {
      await this.service("restart", flags.user);
    },
  });

  protected async service(
    action: "start" | "stop" | "restart",
    user?: boolean,
  ): Promise<void> {
    const mode = this.paths.mode(user);
    const command = this.services.command(action, mode);
    if (!command || !this.services.installed(mode)) {
      throw new AlephaError(
        `No Bay service is installed here (${this.services.unitPath(mode)}). Install Bay with install.sh, or run it in this terminal with: bay start${mode === "user" ? " --user" : ""} --foreground`,
      );
    }
    await this.services.run(command);
  }
}
