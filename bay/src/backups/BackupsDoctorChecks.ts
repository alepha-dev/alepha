import { statfsSync, statSync } from "node:fs";
import { dirname } from "node:path";

import { $hook, $inject } from "alepha";

import { ConfigStore } from "../config/ConfigStore.ts";
import { JsonFile } from "../config/JsonFile.ts";
import { StateStore } from "../config/StateStore.ts";
import { BayDoctor } from "../core/BayDoctor.ts";
import { BayPaths } from "../core/BayPaths.ts";
import { stateSchema } from "../schemas/stateSchema.ts";
import { DirTarget, S3Target } from "./BackupTarget.ts";
import { BackupTargetProvider } from "./BackupTargetProvider.ts";

/** `bay doctor`'s backups check: a target is set, and it answers. */
export class BackupsDoctorChecks {
  protected static readonly GIB = 1024 ** 3;

  /** The device a path lives on, walking up to the nearest folder that exists. */
  protected static deviceOf(path: string): number | undefined {
    for (let p = path; ; p = dirname(p)) {
      try {
        return statSync(p).dev;
      } catch {
        if (p === dirname(p)) return undefined;
      }
    }
  }

  protected static freeBytes(path: string): number | undefined {
    for (let p = path; ; p = dirname(p)) {
      try {
        const s = statfsSync(p);
        return s.bavail * s.bsize;
      } catch {
        if (p === dirname(p)) return undefined;
      }
    }
  }

  /**
   * Whether a folder target can outlive the disk it backs up: a folder on
   * the apps' own filesystem dies with it, and is no backup.
   */
  public static checkDirTarget(
    target: string,
    dataDir: string,
  ): { status: "ok" | "fail"; detail: string } {
    const free = BackupsDoctorChecks.freeBytes(target);
    const space =
      free === undefined
        ? ""
        : `, ${(free / BackupsDoctorChecks.GIB).toFixed(1)} GiB free`;
    const a = BackupsDoctorChecks.deviceOf(target);
    if (a !== undefined && a === BackupsDoctorChecks.deviceOf(dataDir))
      return {
        status: "fail",
        detail: `${target} is on the same filesystem as the apps' data (${dataDir}): a backup that dies with the disk is not one; mount another disk there${space}`,
      };
    return {
      status: "ok",
      detail: `${target} is on its own filesystem${space}`,
    };
  }

  protected readonly doctor = $inject(BayDoctor);
  protected readonly config = $inject(ConfigStore);
  protected readonly state = $inject(StateStore);
  protected readonly paths = $inject(BayPaths);
  protected readonly targets = $inject(BackupTargetProvider);

  protected readonly onConfigure = $hook({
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
            const disk = BackupsDoctorChecks.checkDirTarget(
              store.target.root,
              config.apps.dataDir ?? paths.dataDir,
            );
            if (disk.status === "fail") return disk;
            where = ` (${disk.detail})`;
          }
          const health = await this.targets.probe();
          if (!health.ok)
            return {
              status: "fail",
              detail: `${store.target.label} does not answer: ${health.error ?? health.status}`,
            };
          const warnings: string[] = [];
          if (!config.apps.backup.enabled) {
            warnings.push(
              "scheduled backups are off (bay set apps:backup:enabled true)",
            );
          }
          if (
            store.target instanceof S3Target &&
            !config.apps.backup.signingKey
          ) {
            warnings.push(
              "apps:backup:signingKey is unset — rotating the key would orphan every backup: pin it (bay set apps:backup:signingKey --pin)",
            );
          }
          if (warnings.length > 0) {
            return {
              status: "warn",
              detail: `${store.target.label} answers, but ${warnings.join("; ")}${where}`,
            };
          }
          return {
            status: "ok",
            detail: `${store.target.label} answers; scheduled backups on${where}`,
          };
        },
      });
      this.doctor.register({
        name: "apps.hostBackup",
        docs: "backups#host-backups",
        run: async (context) => {
          const paths = this.paths.forDoctor(context);
          const config = await this.config.ensure(paths.config);
          if (!config.apps.enabled)
            return { status: "skip", detail: "apps is off" };
          if (!this.targets.target())
            return { status: "skip", detail: "no backup target configured" };
          const recipient = config.apps.backup.hostRecipient;
          if (!recipient) {
            return {
              status: "warn",
              detail:
                "host backups are off: config.json, apps' .env and stack compose files exist only on this host (bay set apps:backup:hostRecipient age1pq1... or age1..., the public key age-keygen prints)",
            };
          }
          let last = this.state.current?.hostBackup?.last;
          if (!last) {
            const raw = await JsonFile.read(paths.state).catch(() => undefined);
            if (raw && typeof raw === "object") {
              const parsed = stateSchema.safeParse(raw);
              if (parsed.success) last = parsed.data.hostBackup?.last;
            }
          }
          const suffix = last ? `; last ${last.at} (${last.files} files)` : "";
          return {
            status: "ok",
            detail: `host backups configured (encrypted to ${recipient.slice(0, 12)}…)${suffix}`,
          };
        },
      });
    },
  });
}
