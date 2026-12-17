import {
  type ProjectErrorForward,
  type DeliveryChange,
  DeliveryChangeRegistry,
} from "@lore/core/api";
import { $inject } from "alepha";
import { $repository, type PgQueryWhere } from "alepha/orm";

import { quests } from "../entities/quests.ts";
import { releases } from "../entities/releases.ts";
import { linkedProjectErrorIds } from "../schemas/questSourceSchema.ts";

/**
 * Work's half of lead time for changes (#Q3008): what completed in a window,
 * with the release tag and the commits that place it in a deploy.
 */
export class WorkDeliveryChanges {
  /**
   * Rows per statement on paged reads: matches the `db.unbounded-read` limit
   * (#Q5489).
   */
  protected static readonly PAGE = 1000;

  protected readonly registry = $inject(DeliveryChangeRegistry);
  protected readonly quests = $repository(quests);
  protected readonly releases = $repository(releases);

  constructor() {
    this.registry.register(
      (projectId, window) => this.changes(projectId, window),
      (projectId) => this.forwards(projectId),
    );
  }

  protected async forwards(projectId: number): Promise<ProjectErrorForward[]> {
    const seen = new Set<number>();
    const out: ProjectErrorForward[] = [];
    let after: number | undefined;
    for (;;) {
      const rows = await this.quests.findMany({
        where: {
          projectId: { eq: projectId },
          source: { like: '%"projectErrorId%' },
          ...(after !== undefined ? { id: { gt: after } } : {}),
        } as PgQueryWhere<typeof quests.schema>,
        columns: ["id", "source", "completedAt"],
        orderBy: { column: "id", direction: "asc" },
        limit: WorkDeliveryChanges.PAGE,
      });
      for (const row of rows) {
        for (const errorId of linkedProjectErrorIds(row.source)) {
          if (seen.has(errorId)) continue;
          seen.add(errorId);
          out.push({
            errorId,
            ...(row.completedAt ? { completedAt: row.completedAt } : {}),
          });
        }
      }
      if (rows.length < WorkDeliveryChanges.PAGE) {
        return out;
      }
      after = rows[rows.length - 1]!.id;
    }
  }

  protected async changes(
    projectId: number,
    window: { from?: string; to?: string },
  ): Promise<DeliveryChange[]> {
    const [rows, tags] = await Promise.all([
      this.readCompletedQuests(projectId, window),
      this.releases.findMany({
        where: { projectId: { eq: projectId } },
        columns: ["id", "tag"],
      }),
    ]);
    const tagOf = new Map(tags.map((row) => [row.id, row.tag]));
    return rows.flatMap((row) => {
      const tag = row.releaseId ? tagOf.get(row.releaseId) : undefined;
      return row.completedAt
        ? [
            {
              completedAt: row.completedAt,
              ...(tag ? { tag } : {}),
              commits: (row.commits ?? []).map((commit) => commit.sha),
            },
          ]
        : [];
    });
  }

  /**
   * Pages completed quests in the window by primary key so large delivery
   * reports stay under `db.unbounded-read` (#Q5489).
   */
  protected async readCompletedQuests(
    projectId: number,
    window: { from?: string; to?: string },
  ) {
    const out = [];
    let after: number | undefined;
    for (;;) {
      const page = await this.quests.findMany({
        where: {
          projectId: { eq: projectId },
          completedAt: {
            isNotNull: true,
            ...(window.from ? { gte: window.from } : {}),
            ...(window.to ? { lte: window.to } : {}),
          },
          ...(after !== undefined ? { id: { gt: after } } : {}),
        },
        columns: ["id", "completedAt", "releaseId", "commits"],
        orderBy: { column: "id", direction: "asc" },
        limit: WorkDeliveryChanges.PAGE,
      });
      out.push(...page);
      if (page.length < WorkDeliveryChanges.PAGE) {
        return out;
      }
      after = page[page.length - 1]!.id;
    }
  }
}
