import {
  type ReportsOverviewPart,
  ReportsOverviewRegistry,
} from "@lore/core/api";
import type { ReportsQuery } from "@lore/core/schemas";
import { $inject } from "alepha";

import { ProjectDeliveryReportService } from "./ProjectDeliveryReportService.ts";

/**
 * Ship's part of the Reports Overview tab (#Q5981): the deploys, the errors,
 * and the open ones seen most.
 */
export class DeployReportsOverview {
  protected readonly overview = $inject(ReportsOverviewRegistry);
  protected readonly reports = $inject(ProjectDeliveryReportService);

  constructor() {
    this.overview.register({
      capability: "ship",
      requires: "error:read",
      read: (projectId, query) => this.read(projectId, query),
    });
  }

  protected async read(
    projectId: number,
    query: ReportsQuery,
  ): Promise<ReportsOverviewPart> {
    const report = await this.reports.report(projectId, query);
    return {
      delivery: {
        deploys: report.deploys,
        failed: report.failed,
        errorsOpen: report.open.count,
        errorsOpened: report.opened,
        errorsFixed: report.fixed.value ?? 0,
      },
      attention: report.errors.open.slice(0, 5).map((error) => ({
        kind: "error",
        id: String(error.id),
        title: error.message ? `${error.name}: ${error.message}` : error.name,
        count: error.count,
      })),
    };
  }
}
