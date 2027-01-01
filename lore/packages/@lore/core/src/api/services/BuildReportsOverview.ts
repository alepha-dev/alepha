import { $inject } from "alepha";

import { ProjectBuildReportService } from "./ProjectBuildReportService.ts";
import {
  type ReportsOverviewPart,
  ReportsOverviewRegistry,
} from "./ReportsOverviewRegistry.ts";

/**
 * Build's part of the Reports Overview tab (#Q6818): the whole verify, and
 * what every app weighs packed.
 */
export class BuildReportsOverview {
  protected readonly overview = $inject(ReportsOverviewRegistry);
  protected readonly reports = $inject(ProjectBuildReportService);

  constructor() {
    this.overview.register({
      capability: "reports",
      option: "build",
      read: async (projectId, query): Promise<ReportsOverviewPart> => {
        const { branch, machine, verify, packed, runs } =
          await this.reports.report(projectId, query);
        return branch && runs.length > 0
          ? { build: { branch, machine, verify, packed } }
          : {};
      },
    });
  }
}
