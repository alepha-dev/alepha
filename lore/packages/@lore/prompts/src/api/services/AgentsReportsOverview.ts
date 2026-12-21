import { ReportsOverviewRegistry } from "@lore/core/api";
import { $inject } from "alepha";

import { ProjectAgentsReportService } from "./ProjectAgentsReportService.ts";

/**
 * Prompts' part of the Reports Overview tab (#Q5981): the agent jobs, and the
 * last that failed.
 */
export class AgentsReportsOverview {
  protected readonly overview = $inject(ReportsOverviewRegistry);
  protected readonly reports = $inject(ProjectAgentsReportService);

  constructor() {
    this.overview.register({
      capability: "prompts",
      requires: "machine:read",
      read: async (projectId, query) => {
        const report = await this.reports.report(projectId, query);
        return {
          jobs: {
            jobs: report.jobs,
            succeeded: report.succeeded.value,
            ...(report.since ? { since: report.since } : {}),
          },
          attention: report.failures.slice(0, 4).map((job) => ({
            kind: "job",
            id: job.id,
            title: job.reason ? `${job.prompt}: ${job.reason}` : job.prompt,
            at: job.at,
          })),
        };
      },
    });
  }
}
