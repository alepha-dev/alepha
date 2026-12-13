import { $inject } from "alepha";
import { $logger } from "alepha/logger";

import { ConfigStore } from "../config/ConfigStore.ts";
import { StateStore } from "../config/StateStore.ts";
import { ControlServer } from "../control/ControlServer.ts";
import { BayInfo } from "../core/BayInfo.ts";
import type { BayPathSet } from "../core/BayPaths.ts";
import { BayDaemon } from "./BayDaemon.ts";

/**
 * What every running Bay has, whatever its modules: its config, its state,
 * and the control socket with the routes the CLI needs (`status`, `reload`,
 * `stop`). Registered first, so modules start after them and stop before.
 */
export class CoreParts {
  protected readonly log = $logger();
  protected readonly daemon = $inject(BayDaemon);
  protected readonly config = $inject(ConfigStore);
  protected readonly state = $inject(StateStore);
  protected readonly control = $inject(ControlServer);
  protected readonly info = $inject(BayInfo);
  protected paths?: BayPathSet;

  constructor() {
    this.daemon.register({
      name: "config",
      start: async ({ paths }) => {
        this.paths = paths;
        await this.config.load(paths.config);
      },
      stop: () => {},
    });

    this.daemon.register({
      name: "state",
      start: async ({ paths }) => {
        await this.state.load(paths.state);
        await this.state.update((state) => {
          state.version = this.info.version;
          state.startedAt = new Date().toISOString();
        });
      },
      stop: () => {},
    });

    this.control.route("GET", "/v1/status", () => ({
      version: this.info.version,
      bun: this.info.bunVersion,
      pid: process.pid,
      mode: this.paths?.mode,
      startedAt: this.state.current.startedAt,
      machineId: this.state.current.machineId,
      lore: this.state.current.lore,
    }));

    this.control.route("POST", "/v1/reload", async () => {
      await this.config.reload();
      return { ok: true };
    });

    this.control.route("POST", "/v1/stop", () => {
      // Answer first: the stop closes this very socket.
      setTimeout(() => void this.daemon.stop(), 50);
      return { ok: true };
    });

    this.daemon.register({
      name: "control",
      start: ({ paths }) => this.control.start(paths),
      stop: () => this.control.stop(),
    });
  }
}
