import {
  DashboardMetricRegistry,
  type DashboardMetricResolver,
  type DashboardResolvable,
} from "@lore/core/api";
import {
  type DashboardCardValue,
  DashboardMetricCatalog,
} from "@lore/core/schemas";
import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $repository } from "alepha/orm";

import { questUsage } from "../entities/questUsage.ts";
import type { QuestUsageEntry } from "../schemas/questUsageEntrySchema.ts";
import { QuestUsageService } from "./QuestUsageService.ts";

/**
 * What the board's window cost, by agent and model (#E212, #Q5138): Claude,
 * Copilot and Gemini side by side, in dollars, from the usage entries
 * recorded in the window. Self-reported entries stay out of the rows and
 * are summed apart in `detail.selfReportedUsd`; entries with no known
 * dollars are counted in `detail.unpriced`, never as $0.
 *
 * A row is `agent · model`, its `meta` the dollars (`?` when none of its
 * entries has any), its `progress` its share of the window's dollars. At
 * most {@link MAX_ROWS}, dearest first.
 */
export class CostByAgentMetric implements DashboardMetricResolver {
  public static readonly MAX_ROWS = 8;

  protected readonly dashboard = $inject(DashboardMetricRegistry);

  constructor() {
    this.dashboard.register(this);
  }

  readonly metric = "costByAgent";

  protected readonly catalog = $inject(DashboardMetricCatalog);
  protected readonly usage = $inject(QuestUsageService);
  protected readonly rows = $repository(questUsage);
  protected readonly dateTime = $inject(DateTimeProvider);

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
      const projectIds = entry.scope.projectIds;
      if (projectIds.length === 0) {
        out.set(entry.card.id, { empty: "noData", detail: {} });
        continue;
      }
      const since = this.dateTime
        .now()
        .subtract(entry.windowDays, "day")
        .toISOString();
      const rows = await this.rows.findMany({
        where: {
          projectId: { inArray: projectIds },
          createdAt: { gte: since },
        },
      });
      if (rows.length === 0) {
        out.set(entry.card.id, { empty: "noActivity", detail: {} });
        continue;
      }
      const entries = rows.map((it) => this.usage.entryOf(it));
      const total = this.usage.totalOf(entries);
      const groups = new Map<string, QuestUsageEntry[]>();
      for (const it of entries) {
        if (it.source === "self-reported") continue;
        const key = it.model ? `${it.agent} · ${it.model}` : it.agent;
        groups.set(key, [...(groups.get(key) ?? []), it]);
      }
      const sums = [...groups.entries()]
        .map(([title, list]) => ({ title, sum: this.usage.sumOf(list) }))
        .sort((a, b) => b.sum.costUsd - a.sum.costUsd);
      out.set(entry.card.id, {
        value: total.costUsd,
        unit: "usd",
        rows: sums.slice(0, CostByAgentMetric.MAX_ROWS).map((it) => ({
          title: it.title,
          meta:
            it.sum.costUsd > 0 || it.sum.unpriced === 0
              ? `$${it.sum.costUsd.toFixed(2)}`
              : "?",
          ...(total.costUsd > 0
            ? {
                progress: Math.round((it.sum.costUsd / total.costUsd) * 100),
              }
            : {}),
        })),
        detail: {
          totalUsd: total.costUsd,
          selfReportedUsd: total.selfReported.costUsd,
          unpriced: total.unpriced,
        },
        link: this.catalog.get(this.metric).link(entry.card.scope, {
          projectSlug: entry.scope.projects[0]?.slug,
        }),
      });
    }
    return out;
  }
}
