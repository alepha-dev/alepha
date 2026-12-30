import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { $env, $inject, z } from "alepha";
import { ShellProvider } from "alepha/system";

import type { BayMode } from "./BayPaths.ts";

/**
 * Bay as a service of the host's supervisor: systemd on Linux (a system unit
 * as root, a user unit otherwise), launchd on macOS (a LaunchAgent).
 *
 * The unit is written by `install.sh`; this only drives it. The names are the
 * ones the Go Bay used (`bay.service`, `dev.alepha.bay`), which is also why
 * `install.sh` refuses to run over a Go Bay rather than sharing them.
 */
export type Supervisor = "systemd" | "launchd" | "none";

export interface ServiceCommand {
  cmd: string[];
}

export class ServiceManager {
  public static readonly UNIT = "bay.service";
  public static readonly LAUNCHD_LABEL = "dev.alepha.bay";

  protected readonly shell = $inject(ShellProvider);
  protected readonly env = $env(
    z.object({
      XPC_SERVICE_NAME: z.text().optional(),
      XDG_CONFIG_HOME: z.text().optional(),
      INVOCATION_ID: z.text().optional(),
      BAY_LAUNCHD_LABEL: z.text().optional(),
    }),
  );

  /**
   * The LaunchAgent's name. `BAY_LAUNCHD_LABEL` moves it, as `BAY_HOME` moves
   * the files: a spec's Bay on a Mac must never reach the machine's own.
   */
  public get launchdLabel(): string {
    return this.env.BAY_LAUNCHD_LABEL ?? ServiceManager.LAUNCHD_LABEL;
  }

  public supervisor(): Supervisor {
    if (process.platform === "darwin") {
      return "launchd";
    }
    if (process.platform === "linux" && Bun.which("systemctl")) {
      return "systemd";
    }
    return "none";
  }

  /**
   * Whether this process is the LaunchAgent itself: launchd names the job
   * it started in `XPC_SERVICE_NAME`.
   */
  public underLaunchd(): boolean {
    return this.env.XPC_SERVICE_NAME === this.launchdLabel;
  }

  public unitPath(mode: BayMode): string {
    if (this.supervisor() === "launchd") {
      return join(
        homedir(),
        "Library",
        "LaunchAgents",
        `${this.launchdLabel}.plist`,
      );
    }
    if (mode === "system") {
      return `/etc/systemd/system/${ServiceManager.UNIT}`;
    }
    const base = this.env.XDG_CONFIG_HOME ?? join(homedir(), ".config");
    return join(base, "systemd", "user", ServiceManager.UNIT);
  }

  public installed(mode: BayMode): boolean {
    return existsSync(this.unitPath(mode));
  }

  /**
   * The command that performs `action` on the service, or undefined when this
   * host has no supervisor Bay knows.
   */
  public command(
    action: "start" | "stop" | "restart",
    mode: BayMode,
  ): ServiceCommand | undefined {
    const supervisor = this.supervisor();
    if (supervisor === "systemd") {
      const scope = mode === "user" ? ["--user"] : [];
      return { cmd: ["systemctl", ...scope, action, ServiceManager.UNIT] };
    }
    if (supervisor === "launchd") {
      const target = `gui/${process.getuid?.() ?? 0}/${this.launchdLabel}`;
      if (action === "stop") {
        return { cmd: ["launchctl", "kill", "SIGTERM", target] };
      }
      return { cmd: ["launchctl", "kickstart", "-k", target] };
    }
    return undefined;
  }

  /**
   * Whether the supervisor runs this very process, so it starts it again
   * once stopped (#Q5284): a systemd unit names its invocation, launchd its
   * job.
   */
  public supervised(mode: BayMode): boolean {
    const supervisor = this.supervisor();
    if (supervisor === "launchd") return this.underLaunchd();
    if (supervisor === "systemd") {
      return Boolean(this.env.INVOCATION_ID) && this.installed(mode);
    }
    return false;
  }

  /**
   * The command that restarts this Bay from inside it: systemd queues the
   * job without waiting on it (the stop kills its caller), launchd kills and
   * starts the job again.
   */
  public selfRestart(mode: BayMode): ServiceCommand | undefined {
    const command = this.command("restart", mode);
    if (!command || command.cmd[0] !== "systemctl") return command;
    return {
      cmd: ["systemctl", "--no-block", ...command.cmd.slice(1)],
    };
  }

  public async run(command: ServiceCommand): Promise<void> {
    await this.shell.run(command.cmd);
  }
}
