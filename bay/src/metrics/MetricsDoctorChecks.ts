import { userInfo } from "node:os";

import { $hook, $inject } from "alepha";
import { ShellProvider } from "alepha/system";

import { ConfigStore } from "../config/ConfigStore.ts";
import { ControlClient } from "../control/ControlClient.ts";
import { BayDoctor, type DoctorResult } from "../core/BayDoctor.ts";
import { BayPaths } from "../core/BayPaths.ts";
import { ServiceManager } from "../core/ServiceManager.ts";
import { UNIT_NOT_FOUND, UnitWatcher } from "./UnitWatcher.ts";

/**
 * `bay doctor`'s metrics checks: the link that carries the readings, the
 * watched units systemd can see, and, for a user-mode Bay on Linux, the
 * linger that keeps it running after logout.
 */
export class MetricsDoctorChecks {
  protected readonly doctor = $inject(BayDoctor);
  protected readonly config = $inject(ConfigStore);
  protected readonly paths = $inject(BayPaths);
  protected readonly control = $inject(ControlClient);
  protected readonly services = $inject(ServiceManager);
  protected readonly watcher = $inject(UnitWatcher);
  protected readonly shell = $inject(ShellProvider);

  protected readonly configure = $hook({
    on: "configure",
    handler: () => {
      this.doctor.register({
        name: "metrics.lore",
        docs: "lore-connector#enrolling",
        run: async (context) => {
          const paths = this.paths.forDoctor(context);
          const config = this.config.parse(
            await this.config.readRaw(paths.config),
          );
          if (!config.metrics.enabled) {
            return { status: "skip", detail: "metrics is off" };
          }
          if (!config.lore.url || !config.lore.token) {
            return {
              status: "warn",
              detail: "lore:url or lore:token is not set: readings go nowhere",
            };
          }
          if (!(await this.control.alive(paths.socket))) {
            return { status: "warn", detail: "Bay is not running" };
          }
          const status = await this.control.request<{
            lore?: { connected?: boolean; lastConnectedAt?: string };
          }>(paths.socket, "GET", "/v1/status");
          return status.lore?.connected
            ? { status: "ok", detail: `linked to ${config.lore.url}` }
            : {
                status: "fail",
                detail: `not linked to ${config.lore.url}${status.lore?.lastConnectedAt ? ` since ${status.lore.lastConnectedAt}` : ""}: check lore:token and that Lore is reachable`,
              };
        },
      });

      this.doctor.register({
        name: "metrics.units",
        docs: "operating#checking-the-host",
        run: async (context): Promise<DoctorResult> => {
          if (this.services.supervisor() !== "systemd") {
            return { status: "skip", detail: "no systemd here" };
          }
          const paths = this.paths.forDoctor(context);
          await this.config.ensure(paths.config);
          const units = this.watcher.units();
          if (units.length === 0) {
            return { status: "skip", detail: "no unit is watched" };
          }
          const states = await this.watcher.read(units, paths.mode);
          const missing = units.filter(
            (unit) => !states[unit] || states[unit] === UNIT_NOT_FOUND,
          );
          return missing.length === 0
            ? { status: "ok", detail: `watching ${units.join(", ")}` }
            : {
                status: "warn",
                detail: `systemd does not know ${missing.join(", ")}${paths.mode === "user" ? " (a user-mode Bay sees user units only)" : ""}`,
              };
        },
      });

      this.doctor.register({
        name: "metrics.linger",
        docs: "installation#bay-as-a-user",
        run: async (context): Promise<DoctorResult> => {
          const mode = this.paths.forDoctor(context).mode;
          if (mode !== "user" || this.services.supervisor() !== "systemd") {
            return {
              status: "skip",
              detail: "only a user-mode Bay under systemd",
            };
          }
          const name = userInfo().username;
          const result = await this.shell.capture([
            "loginctl",
            "show-user",
            name,
            "-p",
            "Linger",
          ]);
          return result.stdout.trim() === "Linger=yes"
            ? {
                status: "ok",
                detail: `${name} lingers: Bay runs after logout`,
              }
            : {
                status: "warn",
                detail: `Bay stops when ${name} logs out: run loginctl enable-linger ${name}`,
              };
        },
      });
    },
  });
}
