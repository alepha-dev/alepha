import { $inject } from "alepha";
import { $job } from "alepha/api/jobs";
import { $logger } from "alepha/logger";

import { BuildReportService } from "../services/BuildReportService.ts";
import { ProjectLimits } from "../services/ProjectLimits.ts";

/**
 * Keeps `build_reports` bounded, as `QualityJobs` does `quality_runs`: a cap
 * of rows per project, on `ProjectLimits`.
 */
export class BuildReportJobs {
  protected readonly log = $logger();
  protected readonly reports = $inject(BuildReportService);
  protected readonly limits = $inject(ProjectLimits);

  public readonly pruneBuildReports = $job({
    name: "build-reports.prune",
    description: "Prunes each project's build reports down to its limit.",
    cron: "10 3 * * *",
    timeout: [2, "minutes"],
    retry: { retries: 2 },
    handler: async () => {
      const cap = await this.limits.maxBuildReportsPerProject();
      let removed = 0;
      for (const projectId of await this.reports.projectsWithReports()) {
        removed += await this.reports.prune(projectId, cap);
      }
      if (removed > 0) {
        this.log.info(`Pruned ${removed} build report(s) past ${cap}`);
      }
    },
  });
}
