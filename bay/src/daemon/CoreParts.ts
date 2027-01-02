import { $hook, $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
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
  protected readonly dateTime = $inject(DateTimeProvider);
  protected paths?: BayPathSet;

  protected readonly onConfigure = $hook({
    on: "configure",
    priority: "first",
    handler: () => {
      this.daemon.register({
        name: "config",
        overlap: true,
        start: async ({ paths }) => {
          this.paths = paths;
          await this.config.load(paths.config);
        },
        stop: () => {},
      });

      this.daemon.register({
        name: "state",
        // During a handoff the store is frozen before this starts, and thawed
        // once the predecessor has left: its writes stay in memory meanwhile.
        overlap: true,
        start: async ({ paths }) => {
          await this.state.load(paths.state);
          // Nothing served needs this on disk: a full one must not keep every
          // app down, restart after restart (#Q6927).
          await this.state.record((state) => {
            state.version = this.info.version;
            state.startedAt = this.dateTime.nowISOString();
          });
        },
        // Stops after every module (parts stop in reverse): the writes they
        // queued land, and one a module still makes after its own stop stays
        // in memory, so nothing writes state.json once the daemon has stopped.
        stop: () => this.state.close(),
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
    },
  });
}
