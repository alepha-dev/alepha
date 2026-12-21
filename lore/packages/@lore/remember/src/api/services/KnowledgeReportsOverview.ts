import { ReportsOverviewRegistry } from "@lore/core/api";
import { $inject } from "alepha";

import { ProjectFoliosReportService } from "./ProjectFoliosReportService.ts";

/**
 * Knowledge's part of the Reports Overview tab (#Q5981): the folios, and those
 * the period wrote.
 */
export class KnowledgeReportsOverview {
  protected readonly overview = $inject(ReportsOverviewRegistry);
  protected readonly reports = $inject(ProjectFoliosReportService);

  constructor() {
    this.overview.register({
      capability: "remember",
      requires: "folio:read",
      read: async (projectId, query) => ({
        folios: await this.reports.written(projectId, query),
      }),
    });
  }
}
