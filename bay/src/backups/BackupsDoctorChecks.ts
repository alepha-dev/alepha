import { $inject } from "alepha";

import { ConfigStore } from "../config/ConfigStore.ts";
import { BayDoctor } from "../core/BayDoctor.ts";
import { BayPaths } from "../core/BayPaths.ts";
import { Backups } from "./Backups.ts";

/** `bay doctor`'s backups check: a target is set, and it answers. */
export class BackupsDoctorChecks {
  protected readonly doctor = $inject(BayDoctor);
  protected readonly config = $inject(ConfigStore);
  protected readonly paths = $inject(BayPaths);
  protected readonly backups = $inject(Backups);

  constructor() {
    this.doctor.register({
      name: "apps.backup",
      run: async ({ user }) => {
        const config = await this.config.load(this.paths.resolve(user).config);
        if (!config.apps.enabled)
          return { status: "skip", detail: "apps is off" };
        const store = this.backups.target();
        if (!store)
          return {
            status: "warn",
            detail:
              "no backup target: the apps' databases exist only on this disk (bay set apps:backup:endpoint ... or a folder target)",
          };
        const health = await this.backups.probe();
        if (health.status !== "ok")
          return {
            status: "fail",
            detail: `${store.target.label} does not answer: ${health.lastError ?? health.status}`,
          };
        return {
          status: config.apps.backup.enabled ? "ok" : "warn",
          detail: config.apps.backup.enabled
            ? `${store.target.label} answers; scheduled backups on`
            : `${store.target.label} answers, but scheduled backups are off (bay set apps:backup:enabled true)`,
        };
      },
    });
  }
}
