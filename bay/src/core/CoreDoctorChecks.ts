import { $hook, $inject } from "alepha";

import { ConfigStore } from "../config/ConfigStore.ts";
import { ControlClient } from "../control/ControlClient.ts";
import { BayDoctor } from "./BayDoctor.ts";
import { BayInfo } from "./BayInfo.ts";
import { BayPaths } from "./BayPaths.ts";
import { ServiceManager } from "./ServiceManager.ts";

/**
 * The checks that hold for every Bay, whatever its modules: the Bun it runs
 * on, the platform, and whether a supervisor keeps it running.
 */
export class CoreDoctorChecks {
  protected readonly doctor = $inject(BayDoctor);
  protected readonly info = $inject(BayInfo);
  protected readonly paths = $inject(BayPaths);
  protected readonly services = $inject(ServiceManager);
  protected readonly config = $inject(ConfigStore);
  protected readonly control = $inject(ControlClient);

  protected readonly onConfigure = $hook({
    on: "configure",
    priority: "first",
    handler: () => {
      this.doctor.register({
        name: "bun",
        docs: "installation#upgrading-bay",
        run: () =>
          this.info.bunInRange()
            ? {
                status: "ok",
                detail: `Bun ${this.info.bunVersion} (tested range ${this.info.bunRange})`,
              }
            : {
                status: "fail",
                detail: `Bun ${this.info.bunVersion} is outside ${this.info.bunRange}: reinstall Bay, which installs Bun ${this.info.pinnedBun}`,
              },
      });

      this.doctor.register({
        name: "platform",
        docs: "installation#what-a-host-needs",
        run: () => {
          const { platform, arch } = this.info;
          if (platform !== "linux" && platform !== "darwin") {
            return { status: "fail", detail: `${platform} is not supported` };
          }
          if (arch !== "x64" && arch !== "arm64") {
            return {
              status: "fail",
              detail: `${arch} is not supported: Bay runs on 64-bit hosts only`,
            };
          }
          return { status: "ok", detail: `${platform}-${arch}` };
        },
      });

      this.doctor.register({
        name: "service",
        docs: "installation#install",
        run: (context) => {
          const mode = this.paths.forDoctor(context).mode;
          const supervisor = this.services.supervisor();
          if (supervisor === "none") {
            return {
              status: "warn",
              detail:
                "no systemd: nothing restarts Bay after a crash or a reboot",
            };
          }
          if (!this.services.installed(mode)) {
            return {
              status: "warn",
              detail: `no ${supervisor} unit at ${this.services.unitPath(mode)}: install Bay with install.sh`,
            };
          }
          return {
            status: "ok",
            detail: `${supervisor} unit ${this.services.unitPath(mode)}`,
          };
        },
      });

      this.doctor.register({
        name: "config",
        docs: "installation#configuration",
        run: async (context) => {
          const { config } = this.paths.forDoctor(context);
          this.config.parse(await this.config.readRaw(config));
          return { status: "ok", detail: `${config} is valid` };
        },
      });

      this.doctor.register({
        name: "daemon",
        docs: "operating#stopping-and-starting",
        run: async (context) => {
          const { socket } = this.paths.forDoctor(context);
          if (!(await this.control.alive(socket))) {
            return { status: "warn", detail: `no Bay answers on ${socket}` };
          }
          const status = await this.control.request<{
            version: string;
            pid: number;
          }>(socket, "GET", "/v1/status");
          return {
            status: "ok",
            detail: `Bay ${status.version} running (pid ${status.pid}) on ${socket}`,
          };
        },
      });
    },
  });
}
