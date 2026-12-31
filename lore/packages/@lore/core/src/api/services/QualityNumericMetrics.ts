import { $inject } from "alepha";

import type { DashboardCardValue } from "../schemas/dashboardCardValueSchema.ts";
import { QualityNumericCatalog } from "../schemas/QualityNumericCatalog.ts";
import { qualityNumericFiltersSchema } from "../schemas/qualityNumericFiltersSchema.ts";
import { DashboardMetricRegistry } from "./DashboardMetricRegistry.ts";
import type { DashboardResolvable } from "./DashboardMetricResolver.ts";
import { QualityService } from "./QualityService.ts";

/**
 * The dashboard resolver for quality metrics. Exact closed UTC
 * dates and their provenance travel together; missing data never becomes zero.
 */
export class QualityNumericMetrics {
  protected readonly dashboard = $inject(DashboardMetricRegistry);
  protected readonly quality = $inject(QualityService);
  constructor() {
    for (const [metric, { column }] of Object.entries(
      QualityNumericCatalog.metrics,
    )) {
      this.dashboard.register({
        metric,
        resolveAll: (cards) => this.resolve(column, cards),
      });
    }
  }
  protected async resolve(
    column: (typeof QualityNumericCatalog.metrics)[keyof typeof QualityNumericCatalog.metrics]["column"],
    cards: DashboardResolvable[],
  ) {
    const out = new Map<
      number,
      Omit<DashboardCardValue, "cardId" | "ok" | "scopeNames">
    >();
    for (const entry of cards) {
      const project = entry.scope.projects[0];
      if (!project || entry.scope.projects.length !== 1) {
        out.set(entry.card.id, { empty: "noData", detail: {} });
        continue;
      }
      const { branch } = qualityNumericFiltersSchema.parse(entry.filters);
      const pair = await this.quality.closedDays(
        project.id,
        branch,
        entry.evaluatedAt,
      );
      // A run may exist without this measure (#Q6715).
      const value = pair.current?.[column];
      const previous = pair.previous?.[column];
      const detail = {
        branch,
        day: pair.day,
        previous_day: pair.previousDay,
        ...(pair.current
          ? {
              commit_sha: pair.current.commitSha,
              updated_at: pair.current.updatedAt,
            }
          : {}),
        ...(pair.previous
          ? {
              ...(previous === undefined ? {} : { previous }),
              previous_commit_sha: pair.previous.commitSha,
              previous_updated_at: pair.previous.updatedAt,
            }
          : {}),
      };
      out.set(entry.card.id, {
        ...(value === undefined ? { empty: "noData" as const } : { value }),
        ...(column.startsWith("coverage") ? { unit: "percent" as const } : {}),
        detail,
        link: {
          route: "reportsQuality",
          params: { projectSlug: project.slug ?? "" },
          query: { branch },
        },
      });
    }
    return out;
  }
}
