import { type DashboardReadShare, ReportStatistics } from "@lore/core/api";
import { displayName, projects, type ReportsQuery } from "@lore/core/schemas";
import { $inject, z } from "alepha";
import { organizationMembers } from "alepha/api/organizations";
import { users } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import {
  $repository,
  type PgQueryWhere,
  SqlExpressionProvider,
  sql,
} from "alepha/orm";

import { questHistoryEvents } from "../entities/questHistoryEvents.ts";
import { type Quest, quests } from "../entities/quests.ts";
import { byPriorityDesc } from "../schemas/questPriority.ts";
import { QuestHoldTime } from "./QuestHoldTime.ts";

/**
 * Which quests a report counts ({@link scopeOf}), for every Reports tab, and
 * the figures the dashboard's flow tiles read (#E77, #Q2653). Callers have
 * already proved `stats:read` on the project.
 */
export class ProjectReportsService {
  /**
   * Maximum completed quests sampled for cycle-time percentiles (#Q5395).
   * Keeps unbounded "all time" queries under `db.unbounded-read` (1,000 rows)
   * while reading every completed quest on projects up to 1,000 completions.
   */
  protected static readonly MAX_CYCLE_SAMPLES = 1000;

  protected readonly quests = $repository(quests);
  protected readonly members = $repository(organizationMembers);
  protected readonly projects = $repository(projects);
  protected readonly users = $repository(users);
  protected readonly sqlx = $inject(SqlExpressionProvider);
  protected readonly dt = $inject(DateTimeProvider);
  protected readonly stats = $inject(ReportStatistics);
  protected readonly holdTime = $inject(QuestHoldTime);

  /**
   * The query a dashboard tile reads a report with (#Q2995): the project's
   * whole history at the default thresholds, so a tile keeps its fixed range
   * and a report asked for the same query cannot disagree with it.
   */
  readonly fixedQuery: ReportsQuery = {};

  /**
   * The "this quest is in scope" where-object every report filters on.
   *
   * Soft-deleted quests are the repository's own filter. Shelved quests were
   * deliberately set aside as out of scope, so they leave both the numerator
   * and the denominator of every chart: a release can hit 100% with shelved
   * quests left over. Completed-based metrics are unaffected by construction,
   * since only a "todo" quest can be shelved.
   *
   * A draft (`draftAt` set) is specified and not ready yet, so it leaves both
   * sides the way a shelved one does. A quest of a `draft` epic carries
   * `draftAt` while nobody has taken it, held and shelved ones included, so
   * one column answers for loose drafts and an epic's alike.
   *
   * ⚠️ **A completed quest is never a draft**, and that is the point. A
   * completed quest can sit in a `draft` epic and keeps its
   * `epicId` there, but nothing stamps `draftAt` on finished work, so it stays
   * in member credit, the burn-up and the weekly contribution series. Completed
   * work is history; draft answers "is this ready to work on", which is not a
   * question a finished quest has.
   *
   * The Work filters of `query` narrow it. `memberId` goes through `and`, so
   * its `or` never shares the top-level key with another filter.
   */
  protected questScope(
    projectId: number,
    query: ReportsQuery = {},
  ): PgQueryWhere<typeof quests.schema> {
    const where: PgQueryWhere<typeof quests.schema> = {
      projectId: { eq: projectId },
      shelvedAt: { isNull: true },
      draftAt: { isNull: true },
    };
    if (query.area !== undefined) where.area = { eq: query.area };
    if (query.priority !== undefined) where.priority = { eq: query.priority };
    if (query.size !== undefined) where.size = { eq: query.size };
    if (query.epicId !== undefined) where.epicId = { eq: query.epicId };
    if (query.releaseId !== undefined) {
      where.releaseId = { eq: query.releaseId };
    }
    if (query.tag !== undefined) {
      Object.assign(where, {
        tags: { like: `%"${query.tag.toLowerCase()}"%` },
      });
    }
    if (query.memberId !== undefined) {
      where.and = [
        {
          or: [
            { acceptedBy: { eq: query.memberId } },
            { completedBy: { eq: query.memberId } },
          ],
        },
      ];
    }
    return where;
  }

  /**
   * {@link questScope} for a reader outside this service.
   */
  async scopeOf(
    projectId: number,
    query: ReportsQuery,
  ): Promise<PgQueryWhere<typeof quests.schema>> {
    return this.questScope(projectId, query);
  }

  /**
   * A completion inside the window: the bound of every "done in the period"
   * figure. The where-object encodes the timestamps for the column.
   */
  protected completedWithin(window: ReportWindow) {
    return {
      isNotNull: true as const,
      ...(window.from ? { gte: window.from } : {}),
      ...(window.to ? { lte: window.to } : {}),
    };
  }

  /**
   * Quests created per day over the project's lifetime, in scope.
   *
   * The burn-up's left half, and the dashboard's burn-up tile (#Q2653) reads
   * it from here rather than restating the query. The period does not apply:
   * a cumulative series starts from everything before it.
   */
  async createdByDay(
    projectId: number,
    query: ReportsQuery,
  ): Promise<Array<{ date: string; count: number }>> {
    return this.createdDaily(this.questScope(projectId, query));
  }

  protected async createdDaily(
    where: PgQueryWhere<typeof quests.schema>,
  ): Promise<Array<{ date: string; count: number }>> {
    const rows = await this.quests.aggregate({
      select: {
        date: { expr: this.sqlx.dateDay(this.quests.table.createdAt) },
        quests: { count: { column: "id" } },
      },
      where,
      groupBy: ["date"],
    });
    return rows.map((row) => ({
      date: String(row.date),
      count: row.quests.count,
    }));
  }

  /**
   * Quests completed per day over the project's lifetime, in scope: the
   * burn-up's right half, and every dashboard flow tile's source (#Q2653).
   */
  async completedByDay(
    projectId: number,
    query: ReportsQuery,
  ): Promise<Array<{ date: string; count: number }>> {
    return this.completedDaily(this.questScope(projectId, query));
  }

  /**
   * {@link createdByDay} and {@link completedByDay} at the {@link fixedQuery},
   * for a dashboard tile: through the board's read share when the tile has
   * one, so the tiles drawn from the same series read it once between them
   * (#Q3490). The key is built here, once, so two tiles cannot spell it
   * differently and miss each other.
   */
  tileCreatedByDay(
    projectId: number,
    reads?: DashboardReadShare,
  ): Promise<Array<{ date: string; count: number }>> {
    const read = () => this.createdByDay(projectId, this.fixedQuery);
    return reads ? reads.once(`createdByDay:${projectId}`, read) : read();
  }

  /**
   * See {@link tileCreatedByDay}.
   */
  tileCompletedByDay(
    projectId: number,
    reads?: DashboardReadShare,
  ): Promise<Array<{ date: string; count: number }>> {
    const read = () => this.completedByDay(projectId, this.fixedQuery);
    return reads ? reads.once(`completedByDay:${projectId}`, read) : read();
  }

  /**
   * Per-dimension quest breakdowns for dashboard `questBreakdown` tiles
   * (#Q5395): each reads only its own dimension at {@link fixedQuery} and
   * shares per `(projectId, dimension)` through `DashboardReadShare`.
   */
  tileBreakdownByArea(
    projectId: number,
    reads?: DashboardReadShare,
  ): Promise<Array<{ area: string; completed: number; remaining: number }>> {
    const read = () =>
      this.questsByArea(this.questScope(projectId, this.fixedQuery), 8);
    return reads
      ? reads.once(`questBreakdown:area:${projectId}`, read)
      : read();
  }

  /**
   * See {@link tileBreakdownByArea}.
   */
  tileBreakdownByPriority(
    projectId: number,
    reads?: DashboardReadShare,
  ): Promise<
    Array<{ priority: Quest["priority"]; completed: number; remaining: number }>
  > {
    const read = () =>
      this.questsByPriority(this.questScope(projectId, this.fixedQuery));
    return reads
      ? reads.once(`questBreakdown:priority:${projectId}`, read)
      : read();
  }

  /**
   * See {@link tileBreakdownByArea}.
   */
  tileBreakdownByTag(
    projectId: number,
    reads?: DashboardReadShare,
  ): Promise<Array<{ tag: string; completed: number; remaining: number }>> {
    const read = () => this.questsByTag(projectId, 8);
    return reads ? reads.once(`questBreakdown:tag:${projectId}`, read) : read();
  }

  protected async completedDaily(
    where: PgQueryWhere<typeof quests.schema>,
  ): Promise<Array<{ date: string; count: number }>> {
    const rows = await this.quests.aggregate({
      select: {
        date: { expr: this.sqlx.dateDay(this.quests.table.completedAt) },
        quests: { count: { column: "id" } },
      },
      where: { ...where, completedAt: { isNotNull: true } },
      groupBy: ["date"],
    });
    return rows.map((row) => ({
      date: String(row.date),
      count: row.quests.count,
    }));
  }

  /**
   * Hours from accepted to completed per completed quest in scope, hold time
   * taken out: a quest waiting on somebody else is not being worked on.
   *
   * Bounded to the most recent {@link MAX_CYCLE_SAMPLES} completed quests
   * (#Q5395) so unbounded "all time" reports on large projects stay under
   * `db.unbounded-read`. `history` is the heavy column of `quests`, so it is
   * read only for the sampled quests whose serialized history holds a `held`
   * event.
   */
  protected async cycleSamples(
    scope: PgQueryWhere<typeof quests.schema>,
    window: ReportWindow = {},
  ): Promise<Array<{ priority: Quest["priority"]; hours: number }>> {
    const where = {
      ...scope,
      acceptedAt: { isNotNull: true },
      completedAt: this.completedWithin(window),
    };
    const rows = await this.quests.findMany({
      where,
      columns: ["id", "priority", "acceptedAt", "completedAt"],
      orderBy: [
        { column: "completedAt", direction: "desc" },
        { column: "id", direction: "desc" },
      ],
      limit: ProjectReportsService.MAX_CYCLE_SAMPLES,
    });
    if (rows.length === 0) {
      return [];
    }
    const oldestCompletedAt = rows[rows.length - 1]!.completedAt!;
    const heldRows = await this.quests.findMany({
      where: {
        and: [
          {
            ...where,
            completedAt: { ...where.completedAt, gte: oldestCompletedAt },
          },
          questHistoryEvents.held,
        ],
      },
      columns: ["id", "history"],
      orderBy: [
        { column: "completedAt", direction: "desc" },
        { column: "id", direction: "desc" },
      ],
      limit: ProjectReportsService.MAX_CYCLE_SAMPLES,
    });
    const historyOf = new Map(heldRows.map((row) => [row.id, row.history]));

    return rows.map((row) => {
      const from = this.dt.of(row.acceptedAt!).valueOf();
      const until = this.dt.of(row.completedAt!).valueOf();
      const held = this.holdTime.within(
        historyOf.get(row.id) ?? [],
        from,
        until,
      );
      return {
        priority: row.priority,
        hours: Math.max(until - from - held, 0) / 3_600_000,
      };
    });
  }

  /**
   * Median cycle time in scope, in hours: of every completed quest, or of one
   * priority's.
   *
   * The dashboard's Cycle time tile reads this (#Q3490).
   */
  async medianCycleTimeHours(
    projectId: number,
    query: ReportsQuery,
    priority?: Quest["priority"],
  ): Promise<number> {
    const scope = this.questScope(projectId, query);
    const samples = await this.cycleSamples(scope, {
      from: query.from,
      to: query.to,
    });
    return this.stats.median(
      samples
        .filter((sample) => !priority || sample.priority === priority)
        .map((sample) => sample.hours),
    );
  }

  /**
   * What needs a human in scope (#Q3491): the attention counts and the oldest
   * open quests. The dashboard's Needs you tile reads this.
   */
  async questAttention(projectId: number, query: ReportsQuery) {
    const scope = this.questScope(projectId, query);
    const staleSince = this.dt
      .now()
      .subtract(query.staleDays ?? 14, "day")
      .toISOString();
    const [attention, aging] = await Promise.all([
      this.attentionCounts(scope, staleSince),
      this.agingRows(scope, query.agingLimit ?? 10),
    ]);
    return { attention, aging };
  }

  /**
   * Stale, not started and blocked quests in scope, in one aggregate.
   */
  protected async attentionCounts(
    scope: PgQueryWhere<typeof quests.schema>,
    staleSince: string,
  ) {
    // Attention counts. A quest is blocked while the one it depends on is
    // still open: `subquery` correlates through the outer `depends_on`.
    const [attentionAgg] = await this.quests.aggregate({
      select: {
        staleQuests: {
          count: {
            column: "id",
            where: {
              acceptedAt: { isNotNull: true, lt: staleSince },
              completedAt: { isNull: true },
              heldAt: { isNull: true },
            },
          },
        },
        notStartedQuests: {
          count: {
            column: "id",
            where: {
              acceptedAt: { isNull: true },
              completedAt: { isNull: true },
              heldAt: { isNull: true },
            },
          },
        },
        // Of those, the ones nobody holds and the ones planned for somebody
        // (#E196): assigned is not started, and it is not unassigned either.
        unassignedQuests: {
          count: {
            column: "id",
            where: {
              acceptedBy: { isNull: true },
              acceptedAt: { isNull: true },
              completedAt: { isNull: true },
              heldAt: { isNull: true },
            },
          },
        },
        assignedNotStartedQuests: {
          count: {
            column: "id",
            where: {
              acceptedBy: { isNotNull: true },
              acceptedAt: { isNull: true },
              completedAt: { isNull: true },
              heldAt: { isNull: true },
            },
          },
        },
        blockedQuests: {
          count: {
            column: "id",
            where: {
              completedAt: { isNull: true },
              dependsOn: { isNotNull: true },
              exists: this.quests.subquery({
                id: { eq: this.quests.table.dependsOn },
                completedAt: { isNull: true },
              }),
            },
          },
        },
      },
      where: scope,
    });

    return {
      staleQuests: Number(attentionAgg?.staleQuests.count) || 0,
      notStartedQuests: Number(attentionAgg?.notStartedQuests.count) || 0,
      unassignedQuests: Number(attentionAgg?.unassignedQuests.count) || 0,
      assignedNotStartedQuests:
        Number(attentionAgg?.assignedNotStartedQuests.count) || 0,
      blockedQuests: Number(attentionAgg?.blockedQuests.count) || 0,
    };
  }

  /**
   * The oldest open quests in scope, oldest first, with their age in days.
   */
  protected async agingRows(
    scope: PgQueryWhere<typeof quests.schema>,
    limit: number,
  ) {
    // Oldest still-open (accepted, not completed) quests. A held quest is not
    // aging: it is waiting, and it shows as held.
    const rows = await this.quests.findMany({
      where: {
        ...scope,
        acceptedAt: { isNotNull: true },
        completedAt: { isNull: true },
        heldAt: { isNull: true },
      },
      columns: ["shortId", "title", "area", "priority", "acceptedAt"],
      orderBy: { column: "acceptedAt", direction: "asc" },
      limit,
    });

    const now = this.dt.nowMillis();
    return rows.map((row) => {
      // The where above guarantees it; the column is optional in the schema.
      const acceptedMs = row.acceptedAt
        ? this.dt.of(row.acceptedAt).valueOf()
        : now;
      return {
        shortId: row.shortId,
        title: row.title,
        area: row.area ?? "Unassigned",
        priority: row.priority,
        ageDays: Math.floor((now - acceptedMs) / 86400000),
      };
    });
  }

  /**
   * Completed vs remaining per area — top `top` busiest areas.
   */
  protected async questsByArea(
    scope: PgQueryWhere<typeof quests.schema>,
    top: number,
  ): Promise<Array<{ area: string; completed: number; remaining: number }>> {
    const completedCount = {
      count: { column: "id", where: { completedAt: { isNotNull: true } } },
    } as const;
    const remainingCount = {
      count: { column: "id", where: { completedAt: { isNull: true } } },
    } as const;

    const byAreaQuery = await this.quests.aggregate({
      select: {
        area: true,
        id: { count: true },
        completed: completedCount,
        remaining: remainingCount,
      },
      where: scope,
      groupBy: ["area"],
      orderBy: { column: "id.count", direction: "desc" },
      limit: top,
    });

    return byAreaQuery.map((row) => ({
      area: row.area ?? "Unassigned",
      completed: row.completed.count,
      remaining: row.remaining.count,
    }));
  }

  /**
   * Completed vs remaining per priority, most urgent first.
   */
  protected async questsByPriority(
    scope: PgQueryWhere<typeof quests.schema>,
  ): Promise<
    Array<{ priority: Quest["priority"]; completed: number; remaining: number }>
  > {
    const completedCount = {
      count: { column: "id", where: { completedAt: { isNotNull: true } } },
    } as const;
    const remainingCount = {
      count: { column: "id", where: { completedAt: { isNull: true } } },
    } as const;

    const byPriorityQuery = await this.quests.aggregate({
      select: {
        priority: true,
        completed: completedCount,
        remaining: remainingCount,
      },
      where: scope,
      groupBy: ["priority"],
    });

    return byPriorityQuery.sort(byPriorityDesc).map((row) => ({
      priority: row.priority,
      completed: row.completed.count,
      remaining: row.remaining.count,
    }));
  }

  /**
   * Completed vs remaining per tag, computed in SQL across both dialects
   * (#Q5395): `unnest(tags)` on Postgres (`text[]`), `json_each(tags)` on
   * SQLite (JSON text). Returns at most `top` rows ordered by volume desc,
   * tag asc, without reading every quest row into JS.
   *
   * ⚠️ A quest is counted once per tag it holds, so these rows do not sum to
   * the project's quest count.
   */
  protected async questsByTag(
    projectId: number,
    top: number,
  ): Promise<Array<{ tag: string; completed: number; remaining: number }>> {
    const q = this.quests.table;
    const pg = this.quests.provider.dialect === "postgresql";

    const conditions = [
      sql`${q.deletedAt} IS NULL`,
      sql`${q.projectId} = ${projectId}`,
      sql`${q.shelvedAt} IS NULL`,
      sql`${q.draftAt} IS NULL`,
    ];
    const completedCond = sql`${q.completedAt} IS NOT NULL`;
    const whereClause = sql.join(conditions, sql` AND `);
    const rowSchema = z.object({
      tag: z.string(),
      completed: z.integer(),
      remaining: z.integer(),
    });

    if (pg) {
      return this.quests.query(
        sql`SELECT
              t.tag AS "tag",
              CAST(COUNT(*) FILTER (WHERE ${completedCond}) AS INTEGER) AS "completed",
              CAST(COUNT(*) FILTER (WHERE ${q.completedAt} IS NULL) AS INTEGER) AS "remaining"
            FROM ${q}
            CROSS JOIN LATERAL unnest(${q.tags}) AS t(tag)
            WHERE ${whereClause}
              AND t.tag IS NOT NULL
            GROUP BY t.tag
            ORDER BY COUNT(*) DESC, t.tag ASC
            LIMIT ${top}`,
        rowSchema,
      );
    }

    return this.quests.query(
      sql`SELECT
            je.value AS "tag",
            CAST(SUM(CASE WHEN ${completedCond} THEN 1 ELSE 0 END) AS INTEGER) AS "completed",
            CAST(SUM(CASE WHEN ${q.completedAt} IS NULL THEN 1 ELSE 0 END) AS INTEGER) AS "remaining"
          FROM ${q}, json_each(
            CASE
              WHEN json_valid(${q.tags}) AND json_type(${q.tags}) = 'array' THEN ${q.tags}
              ELSE '[]'
            END
          ) AS je
          WHERE ${whereClause}
            AND je.type = 'text'
          GROUP BY je.value
          ORDER BY COUNT(*) DESC, je.value ASC
          LIMIT ${top}`,
      rowSchema,
    );
  }

  /**
   * The project's members with what the report prints for them: "first last"
   * trimmed, else the username, else a short fallback derived from the uuid.
   */
  async membersOf(
    projectId: number,
  ): Promise<Array<{ userId: string; name: string; picture?: string }>> {
    const organizationId = (
      await this.projects.getOne({ where: { id: { eq: projectId } } })
    ).organizationId!;
    const rows = await this.members.findMany({
      where: { organizationId: { eq: organizationId } },
      columns: ["userId"],
      with: {
        user: {
          type: "left",
          join: users,
          on: ["userId", users.cols.id],
          columns: ["firstName", "lastName", "username", "picture"],
        },
      },
    });
    return rows.map((row) => {
      const user = row.user;
      return {
        userId: row.userId,
        // Through `displayName` (#Q3886): a capitalized name, else the
        // username, else the id's head.
        name: displayName(
          {
            firstName: user?.firstName,
            lastName: user?.lastName,
            username: user?.username,
          },
          row.userId.slice(0, 8),
        ),
        picture: user?.picture ?? undefined,
      };
    });
  }
}

/**
 * A period's bounds, each optional: an absent `from` means no lower bound.
 */
interface ReportWindow {
  from?: string;
  to?: string;
}
