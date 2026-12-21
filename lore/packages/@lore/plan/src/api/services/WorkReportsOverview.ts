import {
  type ReportsOverviewPart,
  ReportsOverviewRegistry,
} from "@lore/core/api";
import type { ReportsQuery } from "@lore/core/schemas";
import { $inject } from "alepha";

import { ProjectFeedbackReportService } from "./ProjectFeedbackReportService.ts";
import { ProjectFlowReportService } from "./ProjectFlowReportService.ts";
import { ProjectReleasesReportService } from "./ProjectReleasesReportService.ts";

/**
 * Plan's parts of the Reports Overview tab (#Q5981), Feedback's under its
 * option and its own read.
 */
export class WorkReportsOverview {
  protected readonly overview = $inject(ReportsOverviewRegistry);
  protected readonly flow = $inject(ProjectFlowReportService);
  protected readonly releases = $inject(ProjectReleasesReportService);
  protected readonly feedback = $inject(ProjectFeedbackReportService);

  constructor() {
    this.overview.register({
      capability: "plan",
      read: (projectId, query) => this.work(projectId, query),
    });
    this.overview.register({
      capability: "plan",
      option: "feedback",
      requires: "feedback:read",
      read: async (projectId, query) => {
        const report = await this.feedback.report(projectId, query);
        return {
          feedback: {
            received: report.received,
            answered: report.answered.value,
          },
        };
      },
    });
  }

  protected async work(
    projectId: number,
    query: ReportsQuery,
  ): Promise<ReportsOverviewPart> {
    const [flow, blockers, release] = await Promise.all([
      this.flow.report(projectId, query),
      this.flow.blockers(projectId, 5),
      this.releases.next(projectId),
    ]);
    return {
      flow: {
        period: flow.period,
        completed: flow.completed,
        created: flow.created,
        open: flow.open.value ?? 0,
        cycle: flow.cycle,
        cycleP85: flow.cycleP85,
      },
      ...(release ? { release } : {}),
      attention: [
        ...blockers.map((quest) => ({
          kind: "blocker" as const,
          id: String(quest.shortId),
          title: quest.title,
          count: quest.blocks,
        })),
        ...flow.quests.inProgress.slice(0, 3).map((quest) => ({
          kind: "quest" as const,
          id: String(quest.shortId),
          title: quest.title,
          minutes: quest.minutes,
        })),
      ],
    };
  }
}
