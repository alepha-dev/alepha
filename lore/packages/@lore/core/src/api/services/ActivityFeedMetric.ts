import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";

import type { DashboardCardLinkValue } from "../schemas/dashboardCardLinkSchema.ts";
import type { DashboardCardValue } from "../schemas/dashboardCardValueSchema.ts";
import { DashboardMetricCatalog } from "../schemas/DashboardMetricCatalog.ts";
import type { ProjectActivityRow } from "../schemas/projectActivityRowSchema.ts";
import { DashboardMetricRegistry } from "./DashboardMetricRegistry.ts";
import type {
  DashboardMetricResolver,
  DashboardResolvable,
} from "./DashboardMetricResolver.ts";
import { ProjectActivityService } from "./ProjectActivityService.ts";
import { ProjectReaderPermissions } from "./ProjectReaderPermissions.ts";
import { ProjectSecurityService } from "./ProjectSecurityService.ts";

/**
 * The project's last recorded writes (#Q2659), as the Activity page lists
 * them: read through `ProjectActivityService.activityPage`, the page's own read
 * behind its gate, so the
 * tile is narrowed to the enabled capabilities exactly as the page is, and
 * names actors the same way.
 */
export class ActivityFeedMetric implements DashboardMetricResolver {
  protected readonly dashboard = $inject(DashboardMetricRegistry);
  protected readonly catalog = $inject(DashboardMetricCatalog);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly security = $inject(ProjectSecurityService);
  protected readonly activity = $inject(ProjectActivityService);
  protected readonly readers = $inject(ProjectReaderPermissions);

  constructor() {
    this.dashboard.register(this);
  }

  readonly metric = "activityFeed";

  /**
   * The typed reference prefix per resource kind, for the row's chip.
   */
  protected readonly prefixes: Record<string, string> = {
    quest: "Q",
    epic: "E",
    folio: "F",
    feedback: "P",
    release: "R",
  };

  async resolveAll(
    cards: DashboardResolvable[],
  ): Promise<
    Map<number, Omit<DashboardCardValue, "cardId" | "ok" | "scopeNames">>
  > {
    const out = new Map<
      number,
      Omit<DashboardCardValue, "cardId" | "ok" | "scopeNames">
    >();
    for (const entry of cards) {
      const project = entry.scope.projects[0];
      if (!project) {
        out.set(entry.card.id, { empty: "noData", detail: {} });
        continue;
      }
      const reader = entry.permissions?.get(project.id) ?? [];
      // The board's window: the feed slot's data gate is "anything in it".
      const page = await this.activity.activityPage(
        project.id,
        {
          size: 8,
          after: this.dateTime
            .now()
            .subtract(entry.windowDays, "day")
            .toISOString(),
        },
        // The kinds the reader's rank reads, and audit metadata only when the
        // rank holds `member:read`, matching `ProjectController.getProjectActivity`
        // (#Q3794, #Q5632).
        {
          reader,
          metadata: this.readers.grants(reader, "member:read"),
        },
      );
      const rows = page.content;
      out.set(entry.card.id, {
        ...(rows.length === 0 ? { empty: "noActivity" as const } : {}),
        value: rows.length,
        rows: rows.map((row) => {
          const prefix = this.prefixes[row.resourceType ?? row.type];
          const link = this.linkFor(project.slug, row);
          return {
            ...(prefix && row.resourceId
              ? { id: `${prefix}${row.resourceId}` }
              : {}),
            title: row.description ?? "",
            at: row.updatedAt ?? row.createdAt,
            excerpt: row.bot?.name ?? row.actor,
            ...(link ? { link } : {}),
            activity: {
              action: row.action,
              type: row.type,
              ...(row.resourceId ? { resourceId: row.resourceId } : {}),
              ...(row.eventCount && row.eventCount > 1
                ? { eventCount: row.eventCount }
                : {}),
              ...(row.metadata ? { metadata: row.metadata } : {}),
            },
          };
        }),
        detail: {},
        link: this.catalog.get(this.metric).link(entry.card.scope, {
          projectSlug: project.slug,
          activity: await this.activityOn(project.id),
        }),
      });
    }
    return out;
  }

  /**
   * Where an activity row points as a named route + params, mirroring
   * `activityResourceHref` on the Activity page (#Q5632). Deleted rows and
   * resource kinds without a page of their own return `undefined`.
   */
  protected linkFor(
    projectSlug: string | undefined,
    row: Pick<ProjectActivityRow, "type" | "action" | "resourceId">,
  ): DashboardCardLinkValue | undefined {
    if (!projectSlug || !row.resourceId || row.action === "delete") {
      return undefined;
    }
    switch (row.type) {
      case "quest":
        return {
          route: "projectQuest",
          params: { projectSlug, shortId: row.resourceId },
        };
      case "epic":
        return {
          route: "projectEpic",
          params: { projectSlug, epicNumber: row.resourceId },
        };
      case "release":
        return {
          route: "projectRelease",
          params: { projectSlug, releaseTag: row.resourceId },
        };
      case "folio":
        return {
          route: "projectFoliosFolio",
          params: { projectSlug, shortId: row.resourceId },
        };
      case "feedback":
        return {
          route: "projectFeedback",
          params: { projectSlug },
        };
      case "monitor":
        return {
          route: "projectMonitor",
          params: { projectSlug, monitorId: row.resourceId },
        };
      default:
        return undefined;
    }
  }

  /**
   * Whether the project's Activity page exists (#Q4413): the tile links to
   * it only then. Memoised per request by the security service.
   */
  protected async activityOn(projectId: number): Promise<boolean> {
    const set = await this.security.capabilitiesOf(projectId);
    return this.security.hasCapability(set, "activity");
  }
}
