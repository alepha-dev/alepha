import { $ownsProject, ProjectReportRegistry } from "@lore/core/api";
import {
  reportsFlowSchema,
  reportsReleasesSchema,
  reportsQuerySchema,
  reportsFeedbackSchema,
  reportsTeamSchema,
} from "@lore/core/schemas";
import { $inject, z } from "alepha";
import { $action } from "alepha/server";
import { $etag } from "alepha/server/etag";

import { ProjectFeedbackReportService } from "../services/ProjectFeedbackReportService.ts";
import { ProjectFlowReportService } from "../services/ProjectFlowReportService.ts";
import { ProjectReleasesReportService } from "../services/ProjectReleasesReportService.ts";
import { ProjectTeamReportService } from "../services/ProjectTeamReportService.ts";

/**
 * The Reports tabs: gate on `stats:read`, cache privately, delegate.
 *
 * The queries live in the services since #Q2653, because the dashboard's flow
 * tiles read the same numbers and two copies of a query is the silent
 * disagreement a shared service exists to prevent.
 */
export class ProjectReportsController {
  protected readonly flow = $inject(ProjectFlowReportService);
  protected readonly releases = $inject(ProjectReleasesReportService);
  protected readonly feedback = $inject(ProjectFeedbackReportService);
  protected readonly team = $inject(ProjectTeamReportService);
  protected readonly sections = $inject(ProjectReportRegistry);

  constructor() {
    const { sections } = this;
    sections.register("flow", (id, query) => this.flow.report(id, query));
    sections.register("releases", (id, query) =>
      this.releases.report(id, query),
    );
    sections.register("feedback", (id, query) =>
      this.feedback.report(id, query),
    );
    sections.register("team", (id, query) => this.team.report(id, query));
  }

  /**
   * Reports "Flow" tab: how fast work moves, and the open quests (#Q5974).
   */
  getReportsFlow = $action({
    path: "/getReportsFlow/:id",
    method: "GET",
    use: [
      $etag({
        control: { private: true, maxAge: 60, staleWhileRevalidate: 300 },
      }),
      $ownsProject({ requires: "stats:read", param: "id" }),
    ],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      query: reportsQuerySchema,
      response: reportsFlowSchema,
    },
    handler: ({ params, query }) => this.flow.report(params.id, query),
  });

  /**
   * Reports "Releases" tab: what each release holds (#Q5975).
   */
  getReportsReleases = $action({
    path: "/getReportsReleases/:id",
    method: "GET",
    use: [
      $etag({
        control: { private: true, maxAge: 60, staleWhileRevalidate: 300 },
      }),
      $ownsProject({ requires: "stats:read", param: "id" }),
    ],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      query: reportsQuerySchema,
      response: reportsReleasesSchema,
    },
    handler: ({ params, query }) => this.releases.report(params.id, query),
  });

  /**
   * Reports "Feedback" tab: from received to shipped (#Q5976). Readable with
   * feedback off, like any existing data: the tab is what the capability
   * gates.
   */
  getReportsFeedback = $action({
    path: "/getReportsFeedback/:id",
    method: "GET",
    use: [
      $etag({
        control: { private: true, maxAge: 60, staleWhileRevalidate: 300 },
      }),
      $ownsProject({ requires: "stats:read", param: "id" }),
    ],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      query: reportsQuerySchema,
      response: reportsFeedbackSchema,
    },
    handler: ({ params, query }) => this.feedback.report(params.id, query),
  });

  /**
   * Reports "Team" tab: workload and contribution per member (#Q3013).
   */
  getReportsTeam = $action({
    path: "/getReportsTeam/:id",
    method: "GET",
    use: [
      $etag({
        control: { private: true, maxAge: 60, staleWhileRevalidate: 300 },
      }),
      $ownsProject({ requires: "stats:read", param: "id" }),
    ],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      query: reportsQuerySchema,
      response: reportsTeamSchema,
    },
    handler: ({ params, query }) => this.team.report(params.id, query),
  });
}
