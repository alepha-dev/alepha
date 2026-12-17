import { $env, $hook, $inject, z } from "alepha";

import { ConfigStore } from "../config/ConfigStore.ts";
import { BayDoctor, type DoctorResult } from "../core/BayDoctor.ts";
import { BayInfo } from "../core/BayInfo.ts";
import { BayPaths } from "../core/BayPaths.ts";
import { BunInstaller } from "./BunInstaller.ts";
import { BAY_PACKAGE } from "./InstallLayout.ts";
import { DEFAULT_REGISTRY, insecureRegistry } from "./VersionInstaller.ts";

/**
 * `bay doctor`'s upgrade checks: the two places an upgrade downloads from
 * (the npm registry, Bun's GitHub release) answer from this machine. Behind
 * a proxy, Bun honours `HTTPS_PROXY`; a mirror goes in `lore:registry`.
 */
export class UpgradeDoctorChecks {
  protected readonly env = $env(
    z.object({
      BAY_REGISTRY: z.string().optional(),
      BAY_INSECURE_REGISTRY: z.string().optional(),
    }),
  );
  protected readonly doctor = $inject(BayDoctor);
  protected readonly config = $inject(ConfigStore);
  protected readonly paths = $inject(BayPaths);
  protected readonly buns = $inject(BunInstaller);
  protected readonly info = $inject(BayInfo);

  protected readonly configure = $hook({
    on: "configure",
    handler: () => {
      this.doctor.register({
        name: "upgrade.registry",
        docs: "installation#proxies-and-mirrors",
        network: true,
        run: async (context) => {
          const raw = await this.config.readRaw(
            this.paths.forDoctor(context).config,
          );
          const registry = (
            this.config.parse(raw).lore.registry ??
            this.env.BAY_REGISTRY ??
            DEFAULT_REGISTRY
          ).replace(/\/$/, "");
          if (this.env.BAY_INSECURE_REGISTRY) {
            try {
              if (insecureRegistry(registry, this.env))
                return {
                  status: "warn",
                  detail: `BAY_INSECURE_REGISTRY is set: upgrades from ${registry} skip the provenance check (for a test registry only)`,
                };
            } catch (error) {
              return { status: "fail", detail: (error as Error).message };
            }
          }
          return reach(
            `${registry}/${BAY_PACKAGE.replace("/", "%2f")}/latest`,
            `${registry} serves ${BAY_PACKAGE}`,
          );
        },
      });

      this.doctor.register({
        name: "upgrade.bun",
        docs: "installation#upgrading-bay",
        network: true,
        run: () =>
          reach(
            `${this.buns.releases()}/bun-v${this.info.pinnedBun}/SHASUMS256.txt`,
            `Bun's release ${this.info.pinnedBun} is reachable`,
          ),
      });
    },
  });
}

const reach = async (url: string, ok: string): Promise<DoctorResult> => {
  try {
    const response = await fetch(url, {
      method: "GET",
      redirect: "follow",
      signal: AbortSignal.timeout(10_000),
    });
    await response.body?.cancel();
    if (response.ok) {
      return { status: "ok", detail: ok };
    }
    return {
      status: "warn",
      detail: `GET ${url} answered ${response.status}: upgrades will fail`,
    };
  } catch (error) {
    return {
      status: "warn",
      detail: `${url} is unreachable (${(error as Error).message}): upgrades will fail. Behind a proxy, set HTTPS_PROXY; for a mirror, bay set lore:registry <url>`,
    };
  }
};
