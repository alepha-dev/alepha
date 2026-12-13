import { homedir } from "node:os";
import { join } from "node:path";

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

  public resolve(user?: boolean): BayPathSet {
    const mode = this.mode(user);
    if (mode === "system") {
      return {
        mode,
        config: "/etc/bay/config.json",
        state: "/var/lib/bay/state.json",
        socket: "/run/bay/control.sock",
        pidFile: "/run/bay/bay.pid",
        dataDir: "/var/lib/bay",
      };
    }
    const home = process.env.BAY_HOME;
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
