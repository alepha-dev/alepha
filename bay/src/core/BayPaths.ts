import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { $env, z } from "alepha";

/**
 * Where Bay keeps its files, by mode.
 *
 * - **system** (root): `/etc/bay/config.json`, `/var/lib/bay/state.json`,
 *   `/run/bay/control.sock`.
 * - **user** (`--user`, or any non-root user): `~/.config/bay/config.json`,
 *   `~/.local/share/bay/state.json`, `~/.local/share/bay/control.sock`.
 *
 * `BAY_HOME` moves every user-mode path under one folder, which is how the
 * specs and the smoke test run a Bay without touching the real home.
 */
export type BayMode = "system" | "user";

export interface BayPathSet {
  mode: BayMode;
  config: string;
  state: string;
  socket: string;
  /** The PID file systemd follows across a handoff (`PIDFile=`). */
  pidFile: string;
  dataDir: string;
}

export class BayPaths {
  public static readonly SYSTEM_SOCKET = "/run/bay/control.sock";
  protected readonly env = $env(
    z.object({
      BAY_SOCKET: z.text().optional(),
      BAY_HOME: z.text().optional(),
    }),
  );

  /**
   * The mode a command runs in: `--user` forces user mode, root is system
   * mode, anyone else is user mode.
   */
  public mode(user?: boolean): BayMode {
    if (user) {
      return "user";
    }
    return process.getuid?.() === 0 ? "system" : "user";
  }

  /**
   * The control socket a client command dials. `BAY_SOCKET` wins. A user
   * that is not root and runs no Bay of its own (no user-mode socket) is a
   * deploy user of the system Bay, reaching `/run/bay/control.sock` through
   * the `bay-control` group: an ssh deploy needs no `--user` and no root.
   */
  public controlSocket(user?: boolean): string {
    const configured = this.env.BAY_SOCKET;
    if (configured) {
      return configured;
    }
    const own = this.resolve(user);
    if (user || own.mode === "system" || existsSync(own.socket)) {
      return own.socket;
    }
    return existsSync(BayPaths.SYSTEM_SOCKET)
      ? BayPaths.SYSTEM_SOCKET
      : own.socket;
  }

  /**
   * The paths a doctor check reads: the daemon's own when it runs them for
   * the inventory (#Q5280), else the mode's.
   */
  public forDoctor(context: {
    user?: boolean;
    paths?: BayPathSet;
  }): BayPathSet {
    return context.paths ?? this.resolve(context.user);
  }

  public resolve(user?: boolean): BayPathSet {
    const mode = this.mode(user);
    if (mode === "system") {
      return {
        mode,
        config: "/etc/bay/config.json",
        state: "/var/lib/bay/state.json",
        socket: BayPaths.SYSTEM_SOCKET,
        pidFile: "/run/bay/bay.pid",
        dataDir: "/var/lib/bay",
      };
    }
    const home = this.env.BAY_HOME;
    const config = home
      ? join(home, "config", "config.json")
      : join(homedir(), ".config", "bay", "config.json");
    const dataDir = home
      ? join(home, "data")
      : join(homedir(), ".local", "share", "bay");
    return {
      mode,
      config,
      state: join(dataDir, "state.json"),
      socket: join(dataDir, "control.sock"),
      pidFile: join(dataDir, "bay.pid"),
      dataDir,
    };
  }
}
