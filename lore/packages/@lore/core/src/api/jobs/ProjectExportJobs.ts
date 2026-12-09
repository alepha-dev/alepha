import { $inject, z } from "alepha";
import { $job } from "alepha/api/jobs";

import { HourlyChecks } from "../services/HourlyChecks.ts";
import { ProjectExportService } from "../services/ProjectExportService.ts";

/**
 * Builds the project exports members ask for (#E198), one queued run per
 * export, and deletes the rows of expired ones hourly (through
 * `HourlyChecks`, so no cron trigger is added).
 */
export class ProjectExportJobs {
  protected readonly exports = $inject(ProjectExportService);
  protected readonly checks = $inject(HourlyChecks);

  public readonly build = $job({
    name: "project-exports.build",
    description:
      "Writes one project export's quests, epics and folios into a zip in the project-exports bucket.",
    schema: z.object({ exportId: z.uuid() }),
    timeout: [10, "minutes"],
    handler: async ({ payload, signal }) => {
      await this.exports.build(payload.exportId, signal);
    },
  });

  constructor() {
    this.checks.register({
      name: "project-exports.prune",
      run: (now) => this.exports.prune(now),
    });
  }
}
