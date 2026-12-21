import { $inject } from "alepha";

import { ProjectQualityReportService } from "./ProjectQualityReportService.ts";
import { QualityService } from "./QualityService.ts";
import {
  type ReportsOverviewPart,
  ReportsOverviewRegistry,
} from "./ReportsOverviewRegistry.ts";

/**
 * Quality's part of the Reports Overview tab: the latest run's coverage.
 */
export class QualityReportsOverview {
  protected readonly overview = $inject(ReportsOverviewRegistry);
  protected readonly reports = $inject(ProjectQualityReportService);
  protected readonly quality = $inject(QualityService);

  constructor() {
    this.overview.register({
      capability: "reports",
      option: "quality",
      read: async (projectId, query): Promise<ReportsOverviewPart> => {
        const report = await this.reports.report(projectId, query, (run) =>
          this.quality.resource(run),
        );
        const { latest } = report;
        return latest
          ? {
              quality: {
                coverage: {
                  value: latest.coverageLines,
                  series: report.runs.toReversed().map((run) => ({
                    date: run.day,
                    value: run.coverageLines,
                  })),
                },
                tests: latest.testsTotal,
                failing: latest.testsFailed,
              },
            }
          : {};
      },
    });
  }
}
