import { statfsSync, statSync } from "node:fs";
import { dirname } from "node:path";

import { $hook, $inject } from "alepha";

import { ConfigStore } from "../config/ConfigStore.ts";
import { BayDoctor } from "../core/BayDoctor.ts";
import { BayPaths } from "../core/BayPaths.ts";
import { DirTarget } from "./BackupTarget.ts";
import { BackupTargetResolver } from "./BackupTargetResolver.ts";

const GIB = 1024 ** 3;

/** The device a path lives on, walking up to the nearest folder that exists. */
const deviceOf = (path: string): number | undefined => {
  for (let p = path; ; p = dirname(p)) {
    try {
      return statSync(p).dev;
    } catch {
      if (p === dirname(p)) return undefined;
    }
  }
};

const freeBytes = (path: string): number | undefined => {
  for (let p = path; ; p = dirname(p)) {
    try {
      const s = statfsSync(p);
      return s.bavail * s.bsize;
    } catch {
      if (p === dirname(p)) return undefined;
    }
  }
};

/**
 * Whether a folder target can outlive the disk it backs up: a folder on
 * the apps' own filesystem dies with it, and is no backup.
 */
export const checkDirTarget = (
  target: string,
  dataDir: string,
): { status: "ok" | "fail"; detail: string } => {
  const free = freeBytes(target);
  const space =
    free === undefined ? "" : `, ${(free / GIB).toFixed(1)} GiB free`;
  const a = deviceOf(target);
  if (a !== undefined && a === deviceOf(dataDir))
    return {
      status: "fail",
      detail: `${target} is on the same filesystem as the apps' data (${dataDir}): a backup that dies with the disk is not one; mount another disk there${space}`,
    };
  return { status: "ok", detail: `${target} is on its own filesystem${space}` };
};

/** `bay doctor`'s backups check: a target is set, and it answers. */
export class BackupsDoctorChecks {
  protected readonly doctor = $inject(BayDoctor);
  protected readonly config = $inject(ConfigStore);
  protected readonly paths = $inject(BayPaths);
  protected readonly targets = $inject(BackupTargetResolver);

  protected readonly configure = $hook({
    on: "configure",
    handler: () => {
      this.doctor.register({
        name: "apps.backup",
        docs: "backups#where-backups-go",
        network: true,
        run: async (context) => {
          const paths = this.paths.forDoctor(context);
          const config = await this.config.ensure(paths.config);
          if (!config.apps.enabled)
            return { status: "skip", detail: "apps is off" };
          const store = this.targets.target();
          if (!store)
            return {
              status: "warn",
              detail:
                "no backup target: the apps' databases exist only on this disk (bay set apps:backup:endpoint ..., or apps:backup:target dir with apps:backup:path)",
            };
          let where = "";
          if (store.target instanceof DirTarget) {
            const disk = checkDirTarget(
              store.target.root,
              config.apps.dataDir ?? paths.dataDir,
            );
            if (disk.status === "fail") return disk;
            where = ` (${disk.detail})`;
          }
          const health = await this.targets.probeOnce();
          if (health.status !== "ok")
            return {
              status: "fail",
              detail: `${store.target.label} does not answer: ${health.error ?? health.status}`,
            };
          return {
            status: config.apps.backup.enabled ? "ok" : "warn",
            detail: config.apps.backup.enabled
              ? `${store.target.label} answers; scheduled backups on${where}`
              : `${store.target.label} answers, but scheduled backups are off (bay set apps:backup:enabled true)${where}`,
          };
        },
      });
    },
  });
}
