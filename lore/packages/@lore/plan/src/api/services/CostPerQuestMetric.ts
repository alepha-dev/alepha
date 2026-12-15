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

import { quests } from "../entities/quests.ts";
import { QuestUsageService } from "./QuestUsageService.ts";

/**
 * What a completed quest cost, on average, over the board's window
 * (#E212, #Q5138): the headline dollars (job and measured entries) of the
 * quests completed in the window that have any known dollars, over how
 * many they are. A quest with no usage, or only usage with no price, is
 * left out rather than counted as free.
 *
 * `detail`: `quests` (with known dollars), `completed` (all completed in the
 * window), `totalUsd`, `selfReportedUsd` (summed apart, never in the value)
 * and `unpriced` (entries with no known dollars).
 */
export class CostPerQuestMetric implements DashboardMetricResolver {
  protected readonly dashboard = $inject(DashboardMetricRegistry);

  constructor() {
    this.dashboard.register(this);
  }

  readonly metric = "costPerQuest";

  protected readonly catalog = $inject(DashboardMetricCatalog);
  protected readonly usage = $inject(QuestUsageService);
  protected readonly quests = $repository(quests);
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
      const completed = await this.quests.findMany({
        where: {
          projectId: { inArray: projectIds },
          completedAt: { gte: since },
        },
        columns: ["id"],
      });
      const entries = await this.usage.entriesOf(completed.map((it) => it.id));
      // Only the quests with known dollars: one whose entries all have no
      // price would count as $0 and pull the average down.
      const costed = new Set(
        entries
          .filter(
            (it) =>
              it.source !== "self-reported" &&
              it.costKind !== "unknown" &&
              it.costUsd != null,
          )
          .map((it) => it.questId),
      );
      if (costed.size === 0) {
        out.set(entry.card.id, { empty: "noActivity", detail: {} });
        continue;
      }
      const total = this.usage.totalOf(
        entries.map((it) => this.usage.entryOf(it)),
      );
      out.set(entry.card.id, {
        value: Math.round((total.costUsd / costed.size) * 100) / 100,
        unit: "usd",
        detail: {
          quests: costed.size,
          completed: completed.length,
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
