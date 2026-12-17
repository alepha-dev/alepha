import { $env, $hook, $inject, z } from "alepha";
import { DateTimeProvider } from "alepha/datetime";

import { ConfigStore } from "../config/ConfigStore.ts";
import { BayDoctor } from "../core/BayDoctor.ts";
import { BayPaths } from "../core/BayPaths.ts";
import {
  DOCKER_API_VERSION,
  DockerClient,
  dockerSocket,
} from "./DockerClient.ts";

const apiAtLeast = (have: string, want: string): boolean => {
  const [a = 0, b = 0] = have.split(".").map(Number);
  const [c = 0, d = 0] = want.split(".").map(Number);
  return a > c || (a === c && b >= d);
};

/** `bay doctor`'s apps checks: the platform, and Docker over its unix socket. */
export class AppsDoctorChecks {
  protected readonly env = $env(
    z.object({
      DOCKER_HOST: z.string().optional(),
    }),
  );
  protected readonly doctor = $inject(BayDoctor);
  protected readonly config = $inject(ConfigStore);
  protected readonly paths = $inject(BayPaths);
  protected readonly dateTime = $inject(DateTimeProvider);

  protected readonly configure = $hook({
    on: "configure",
    handler: () => {
      this.doctor.register({
        name: "apps.platform",
        docs: "installation#modules",
        run: async () => {
          if (this.config.platform !== "linux") {
            return {
              status: "skip",
              detail: `apps run on Linux only; this is ${this.config.platform}, where Bay runs metrics and runners`,
            };
          }
          return { status: "ok", detail: "Linux" };
        },
      });

      this.doctor.register({
        name: "apps.docker",
        docs: "installation#what-a-host-needs",
        run: async (context) => {
          const config = await this.config.ensure(
            this.paths.forDoctor(context).config,
          );
          if (!config.apps.enabled)
            return { status: "skip", detail: "apps is off" };
          let socket: string;
          try {
            socket = dockerSocket(this.env.DOCKER_HOST);
          } catch (error) {
            return { status: "fail", detail: (error as Error).message };
          }
          try {
            const info = await new DockerClient(socket, this.dateTime).info();
            if (!apiAtLeast(info.apiVersion, DOCKER_API_VERSION)) {
              return {
                status: "fail",
                detail: `Docker ${info.serverVersion} speaks API ${info.apiVersion}; Bay needs ${DOCKER_API_VERSION} or later`,
              };
            }
            return {
              status: "ok",
              detail: `Docker ${info.serverVersion} on ${socket}`,
            };
          } catch (error) {
            return {
              status: "fail",
              detail: `Docker does not answer on ${socket}: ${(error as Error).message}`,
            };
          }
        },
      });
    },
  });
}
