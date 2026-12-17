import type { ReportsBacklog, ReportsQuery } from "@lore/core/schemas";
import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $repository, type PgQueryWhere } from "alepha/orm";

import { quests } from "../entities/quests.ts";
import { ProjectReportsService } from "./ProjectReportsService.ts";

/**
 * The Backlog tab's report (#Q3002): the open work as it stands, in the scope
 * every report shares. All of it is a read of the open quests, so the period
 * only narrows the objectives figure.
 *
 * Drafts are out of that scope and counted apart (#Q4377): one figure, never
 * inside the open quests, their compositions or their age.
 */
export class ProjectBacklogReportService {
  /**
   * Rows per statement on paged reads: matches the `db.unbounded-read` limit
   * (#Q5489).
   */
  protected static readonly PAGE = 1000;

  protected readonly quests = $repository(quests);
  protected readonly reports = $inject(ProjectReportsService);
  protected readonly dt = $inject(DateTimeProvider);

  /**
   * The upper edge of each age bucket, in days. The last one is open.
   */
  protected readonly ageEdges: Array<[key: string, days: number]> = [
    ["under1w", 7],
    ["under1m", 30],
    ["under3m", 90],
    ["under6m", 180],
    ["under1y", 365],
    ["over1y", Number.POSITIVE_INFINITY],
  ];

  async report(
    projectId: number,
    query: ReportsQuery,
  ): Promise<ReportsBacklog> {
    const scope = await this.reports.scopeOf(projectId, query);
    const { draftAt: _notDraft, ...withDrafts } = scope;
    const [open, completedObjectives, shelved, total, drafts] =
      await Promise.all([
        this.readOpen(scope),
        this.countCompletedObjectives(scope, query),
        this.quests.count({
          projectId: { eq: projectId },
          shelvedAt: { isNotNull: true },
        }),
        this.quests.count({ projectId: { eq: projectId } }),
        this.quests.count({
          ...withDrafts,
          draftAt: { isNotNull: true },
        }),
      ]);

    const now = this.dt.nowMillis();
    const days = (at: string) => (now - this.dt.of(at).valueOf()) / 86_400_000;
    const ref = (quest: (typeof open)[number]) => ({
      shortId: quest.shortId,
      title: quest.title,
    });
    const state = (quest: (typeof open)[number]) =>
      quest.heldAt ? "onHold" : quest.acceptedAt ? "inProgress" : "todo";

    const compose = (
      valuesOf: (quest: (typeof open)[number]) => string[],
    ): ReportsBacklog["byArea"] => {
      const rows = new Map<string, ReportsBacklog["byArea"][number]>();
      for (const quest of open) {
        for (const value of valuesOf(quest)) {
          const row = rows.get(value) ?? {
            value,
            todo: 0,
            inProgress: 0,
            onHold: 0,
          };
          row[state(quest)] += 1;
          rows.set(value, row);
        }
      }
      const size = (row: ReportsBacklog["byArea"][number]) =>
        row.todo + row.inProgress + row.onHold;
      return [...rows.values()].toSorted(
        (a, b) => size(b) - size(a) || a.value.localeCompare(b.value),
      );
    };

    return {
      open: open.length,
      drafts,
      byArea: compose((quest) => [quest.area]),
      byTag: compose((quest) => quest.tags),
      byPriority: compose((quest) => [quest.priority]),
      bySize: compose((quest) => [String(quest.size)]),
      age: this.ageEdges.map(([key, edge], index) => {
        const lower = this.ageEdges[index - 1]?.[1] ?? 0;
        return {
          key,
          count: open.filter((quest) => {
            const age = days(quest.createdAt);
            return age >= lower && age < edge;
          }).length,
        };
      }),
      blocked: this.chains(open),
      held: open
        .filter((quest) => quest.heldAt)
        .map((quest) => ({
          ...ref(quest),
          ...(quest.heldBy ? { heldBy: quest.heldBy } : {}),
          heldDays: days(quest.heldAt!),
        }))
        .toSorted((a, b) => b.heldDays - a.heldDays),
      shelvedRate: total > 0 ? (shelved / total) * 100 : 0,
      overdue: open
        .filter((quest) => quest.dueAt && days(quest.dueAt) > 0)
        .map((quest) => ({ ...ref(quest), days: days(quest.dueAt!) }))
        .toSorted((a, b) => b.days - a.days),
      dueSoon: open
        .filter((quest) => {
          const until = quest.dueAt ? -days(quest.dueAt) : -1;
          return until >= 0 && until <= 7;
        })
        .map((quest) => ({ ...ref(quest), days: -days(quest.dueAt!) }))
        .toSorted((a, b) => a.days - b.days),
      hygiene: open
        .filter(
          (quest) => quest.objectives.length === 0 || !quest.description.trim(),
        )
        .map((quest) => ({
          ...ref(quest),
          noObjectives: quest.objectives.length === 0,
          noDescription: !quest.description.trim(),
        })),
      objectives: completedObjectives,
    };
  }

  /**
   * Reads open quests in scope in bounded keyset pages so large backlogs stay
   * under `db.unbounded-read` (#Q5489).
   */
  protected async readOpen(scope: PgQueryWhere<typeof quests.schema>) {
    const out = [];
    let after: number | undefined;
    for (;;) {
      const page = await this.quests.findMany({
        where: {
          ...scope,
          completedAt: { isNull: true },
          ...(after !== undefined ? { id: { gt: after } } : {}),
        },
        columns: [
          "id",
          "shortId",
          "title",
          "area",
          "tags",
          "priority",
          "size",
          "createdAt",
          "acceptedAt",
          "heldAt",
          "heldBy",
          "dueAt",
          "dependsOn",
          "objectives",
          "description",
        ],
        orderBy: { column: "id", direction: "asc" },
        limit: ProjectBacklogReportService.PAGE,
      });
      out.push(...page);
      if (page.length < ProjectBacklogReportService.PAGE) {
        return out;
      }
      after = page[page.length - 1]!.id;
    }
  }

  /**
   * Counts completed and waived objectives across completed quests in scope,
   * paged by primary key so no query exceeds `db.unbounded-read` (#Q5489).
   */
  protected async countCompletedObjectives(
    scope: PgQueryWhere<typeof quests.schema>,
    query: ReportsQuery,
  ): Promise<{ completed: number; waived: number }> {
    let completed = 0;
    let waived = 0;
    let after: number | undefined;
    for (;;) {
      const page = await this.quests.findMany({
        where: {
          ...scope,
          completedAt: {
            isNotNull: true,
            ...(query.from ? { gte: query.from } : {}),
            ...(query.to ? { lte: query.to } : {}),
          },
          ...(after !== undefined ? { id: { gt: after } } : {}),
        },
        columns: ["id", "objectives"],
        orderBy: { column: "id", direction: "asc" },
        limit: ProjectBacklogReportService.PAGE,
      });
      for (const quest of page) {
        for (const objective of quest.objectives) {
          if (objective.completed) completed += 1;
          if (objective.waivedReason) waived += 1;
        }
      }
      if (page.length < ProjectBacklogReportService.PAGE) {
        return { completed, waived };
      }
      after = page[page.length - 1]!.id;
    }
  }

  /**
   * Groups the blocked quests under the open quest at the head of their chain.
   * A predecessor that is completed or out of scope blocks nothing.
   *
   * ⚠️ `seen` guards the walk: `dependsOn` is a plain column, and nothing here
   * should loop forever on a cycle a past write left.
   */
  protected chains<
    T extends {
      id: number;
      shortId: number;
      title: string;
      dependsOn?: number;
    },
  >(open: T[]): ReportsBacklog["blocked"] {
    const byId = new Map(open.map((quest) => [quest.id, quest]));
    const groups = new Map<
      number,
      { blocker: T; blocked: T[]; depth: number }
    >();
    for (const quest of open) {
      let head = quest;
      let depth = 0;
      const seen = new Set([quest.id]);
      while (head.dependsOn !== undefined) {
        const next = byId.get(head.dependsOn);
        if (!next || seen.has(next.id)) break;
        seen.add(next.id);
        head = next;
        depth += 1;
      }
      if (depth === 0) continue;
      const group = groups.get(head.id) ?? {
        blocker: head,
        blocked: [],
        depth: 0,
      };
      group.blocked.push(quest);
      group.depth = Math.max(group.depth, depth);
      groups.set(head.id, group);
    }
    const ref = (quest: T) => ({ shortId: quest.shortId, title: quest.title });
    return [...groups.values()]
      .toSorted((a, b) => b.blocked.length - a.blocked.length)
      .map((group) => ({
        blocker: ref(group.blocker),
        blocked: group.blocked.map(ref),
        depth: group.depth,
      }));
  }
}
