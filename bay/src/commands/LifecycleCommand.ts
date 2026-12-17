import { $inject, AlephaError, z } from "alepha";
import { $command } from "alepha/command";

import { ControlClient } from "../control/ControlClient.ts";
import { BayPaths } from "../core/BayPaths.ts";
import { ServiceManager } from "../core/ServiceManager.ts";
import { DaemonLauncher } from "../daemon/DaemonLauncher.ts";

const userFlag = z
  .boolean()
  .describe("The user-mode Bay, even as root")
  .optional();

/**
 * `bay start`, `stop` and `restart`.
 *
 * `--foreground` runs the daemon in this process, which is what the service
 * unit runs and how Bay is tried (`bunx @alepha/bay start --user
 * --foreground`). Without it, these drive the service the installer wrote.
 */
export class LifecycleCommand {
  protected readonly paths = $inject(BayPaths);
  protected readonly services = $inject(ServiceManager);
  protected readonly control = $inject(ControlClient);
  protected readonly launcher = $inject(DaemonLauncher);

  public readonly start = $command({
    name: "start",
    description:
      "Start Bay (as a service, or in this process with --foreground)",
    flags: z.object({
      user: userFlag,
      foreground: z
        .boolean()
        .describe("Run the daemon in this process until stopped")
        .optional(),
    }),
    handler: async ({ flags }) => {
      if (flags.foreground) {
        await this.launcher.runForeground(flags.user);
        return;
      }
      await this.service("start", flags.user);
    },
  });

  public readonly stop = $command({
    name: "stop",
    description: "Stop the Bay service (or a Bay started with --foreground)",
    flags: z.object({ user: userFlag }),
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
    flags: z.object({ user: userFlag }),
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
