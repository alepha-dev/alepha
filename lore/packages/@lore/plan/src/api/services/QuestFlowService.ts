import { ReportStatistics } from "@lore/core/api";
import { projectCapabilities, type ReportsQuery } from "@lore/core/schemas";
import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $repository, DatabaseProvider, type PgQueryWhere } from "alepha/orm";

import {
  type QuestFlowDaily,
  questFlowDaily,
} from "../entities/questFlowDaily.ts";
import { quests } from "../entities/quests.ts";
import { DashboardFlowSeries } from "./DashboardFlowSeries.ts";
import { ProjectReportsService } from "./ProjectReportsService.ts";
import {
  QuestFlowHistory,
  type QuestFlowRow,
  type QuestFlowState,
} from "./QuestFlowHistory.ts";

export type QuestFlowCounts = Record<QuestFlowState, number>;

export interface QuestFlowPoint extends QuestFlowCounts {
  date: string;
  /**
   * Whether the point is a nightly snapshot, or a reconstruction.
   */
  exact: boolean;
}

/**
 * The state of a project's quests over time (#Q2998): the nightly
 * `quest_flow_daily` snapshot, and the reconstruction for what came before it.
 *
 * Both fold through `QuestFlowHistory`, so a snapshot and the reconstruction
 * of the same day cannot disagree on what a state is.
 */
export class QuestFlowService {
  /**
   * Rows per statement on paged reads: matches the `db.unbounded-read` limit
   * (#Q5489).
   */
  protected static readonly PAGE = 1000;

  /**
   * Project IDs per bulk `deleteMany` chunk so `IN (...)` stays well within
   * SQLite and Postgres parameter limits (#Q5531).
   */
  protected static readonly DELETE_CHUNK = 500;

  protected readonly database = $inject(DatabaseProvider);
  protected readonly quests = $repository(quests);
  protected readonly daily = $repository(questFlowDaily);
  protected readonly capabilities = $repository(projectCapabilities);
  protected readonly history = $inject(QuestFlowHistory);
  protected readonly reports = $inject(ProjectReportsService);
  protected readonly stats = $inject(ReportStatistics);
  protected readonly series = $inject(DashboardFlowSeries);
  protected readonly dt = $inject(DateTimeProvider);

  /**
   * The state counts on each day of `axis`, oldest first.
   *
   * A snapshot serves a query it has a row for: the whole project, or one
   * area, epic or release. A filter on tag, priority or member, or on two
   * dimensions at once, has none, and every day is reconstructed.
   */
  async points(
    projectId: number,
    axis: string[],
    query: ReportsQuery,
  ): Promise<QuestFlowPoint[]> {
    // An axis is empty when its range ends before it starts (`from` after
    // `to`): it has no point, and no bound to read the snapshot between.
    if (axis.length === 0) {
      return [];
    }
    const subject = this.subjectOf(query);
    const stored = subject
      ? await this.daily.findMany({
          where: {
            projectId: { eq: projectId },
            dimension: { eq: subject.dimension },
            subject: { eq: subject.subject },
            // A range rather than `inArray: axis`: uses the day index directly
            // without binding one parameter per day.
            day: { gte: axis[0], lte: axis.at(-1) },
          },
        })
      : [];
    const byDay = new Map(stored.map((row) => [row.day, row]));
    const missing = axis.filter((day) => !byDay.has(day));
    const rebuilt = new Map<string, QuestFlowCounts>();
    if (missing.length > 0) {
      const rows = await this.rows(await this.flowScope(projectId, query));
      for (const day of missing) {
        rebuilt.set(day, this.count(rows, day));
      }
    }
    return axis.map((date) => {
      const row = byDay.get(date);
      return row
        ? {
            date,
            todo: row.todo,
            inProgress: row.inProgress,
            onHold: row.onHold,
            done: row.done,
            // Absent on a row written before drafts were counted (#Q4377).
            draft: row.draft ?? 0,
            exact: true,
          }
        : { date, ...this.empty(), ...rebuilt.get(date), exact: false };
    });
  }

  /**
   * Median and p85 hours per board column, over the quests holding a `moved`
   * event. A held quest's stay counts: it did sit in that column.
   */
  async columnTimes(
    projectId: number,
    query: ReportsQuery,
  ): Promise<
    Array<{
      column: string;
      quests: number;
      medianHours: number;
      p85Hours: number;
    }>
  > {
    const scope = await this.reports.scopeOf(projectId, query);
    const rows = await this.readMovedColumns(scope);
    const now = this.dt.nowMillis();
    const hours = new Map<string, number[]>();
    for (const row of rows) {
      const until = row.completedAt
        ? this.dt.of(row.completedAt).valueOf()
        : now;
      for (const [column, ms] of this.history.columnTimes(row.history, until)) {
        hours.set(column, [...(hours.get(column) ?? []), ms / 3_600_000]);
      }
    }
    return [...hours.entries()]
      .map(([column, values]) => ({
        column,
        quests: values.length,
        medianHours: this.stats.median(values),
        p85Hours: this.stats.percentile(values, 85),
      }))
      .sort((a, b) => a.column.localeCompare(b.column));
  }

  /**
   * Write `day` for every project with Plan on (#Q5531): reads all enabled
   * projects and quests in keyset-paged batches, accumulates counts per
   * `(projectId, dimension, subject)` in one pass, and replaces the day's
   * rows in bulk inside a transaction so same-day re-runs remain idempotent.
   */
  async snapshotAll(day: string): Promise<number> {
    const enabledIds = await this.readEnabledProjectIds();
    if (enabledIds.length === 0) {
      return 0;
    }
    const enabledSet = new Set(enabledIds);
    const rows = (await this.rows({ id: { gt: 0 } })).filter((row) =>
      enabledSet.has(row.projectId),
    );
    const inserts = this.buildInserts(rows, day);
    await this.database.transactional(async () => {
      for (
        let i = 0;
        i < enabledIds.length;
        i += QuestFlowService.DELETE_CHUNK
      ) {
        const chunk = enabledIds.slice(i, i + QuestFlowService.DELETE_CHUNK);
        await this.daily.deleteMany({
          projectId: { inArray: chunk },
          day: { eq: day },
        });
      }
      if (inserts.length > 0) {
        await this.daily.createMany(inserts);
      }
    });
    return inserts.length;
  }

  /**
   * The rows of `day`, replacing any already there: a retried job writes the
   * same night twice, atomically inside a transaction.
   *
   * Every row counts drafts in `draft` (#Q4377), the project and area rows
   * included: a draft is its own band, never inside To do. Before, the
   * project and area rows left drafts out and an epic's rows counted its
   * draft quests in `todo`; those past rows are not rewritten, so a draft
   * epic's `todo` drops into `draft` on the night this shipped. A held
   * quest of a draft epic, which carries `draftAt` too, reads on hold, as
   * its status does.
   *
   * ⚠️ A completed quest is never a draft (`stateAt` reads it done first),
   * so finished work always counts where it was.
   */
  async snapshot(projectId: number, day: string): Promise<number> {
    const rows = await this.rows({
      projectId: { eq: projectId },
    });
    const inserts = this.buildInserts(rows, day);
    await this.database.transactional(async () => {
      await this.daily.deleteMany({
        projectId: { eq: projectId },
        day: { eq: day },
      });
      if (inserts.length > 0) {
        await this.daily.createMany(inserts);
      }
    });
    return inserts.length;
  }

  protected async readEnabledProjectIds(): Promise<number[]> {
    const ids = new Set<number>();
    let after: number | undefined;
    for (;;) {
      const page = await this.capabilities.findMany({
        where: {
          key: { eq: "plan" },
          ...(after !== undefined ? { id: { gt: after } } : {}),
        },
        columns: ["id", "projectId"],
        orderBy: { column: "id", direction: "asc" },
        limit: QuestFlowService.PAGE,
      });
      for (const row of page) {
        ids.add(row.projectId);
      }
      if (page.length < QuestFlowService.PAGE) {
        return [...ids];
      }
      after = page[page.length - 1]!.id;
    }
  }

  protected buildInserts(
    rows: Array<
      QuestFlowRow & {
        projectId: number;
        area: string;
        epicId?: number;
        releaseId?: number;
      }
    >,
    day: string,
  ): Array<
    QuestFlowCounts & {
      projectId: number;
      day: string;
      dimension: QuestFlowDaily["dimension"];
      subject: string;
    }
  > {
    const at = this.history.endOf(day);
    const groups = new Map<string, QuestFlowCounts>();
    const add = (
      projectId: number,
      dimension: QuestFlowDaily["dimension"],
      subject: string,
      state: QuestFlowState,
    ) => {
      const key = `${projectId}\u0000${dimension}\u0000${subject}`;
      const counts = groups.get(key) ?? this.empty();
      counts[state] += 1;
      groups.set(key, counts);
    };

    for (const row of rows) {
      const state = this.history.stateAt(row, at);
      if (!state) {
        continue;
      }
      add(row.projectId, "project", "", state);
      add(row.projectId, "area", row.area, state);
      if (row.epicId !== undefined) {
        add(row.projectId, "epic", String(row.epicId), state);
      }
      if (row.releaseId !== undefined) {
        add(row.projectId, "release", String(row.releaseId), state);
      }
    }

    return [...groups.entries()].map(([key, counts]) => {
      const [projectIdStr, dimension, subject] = key.split("\u0000") as [
        string,
        QuestFlowDaily["dimension"],
        string,
      ];
      return {
        projectId: Number(projectIdStr),
        day,
        dimension,
        subject,
        ...counts,
      };
    });
  }

  /**
   * The snapshot row a query can read, if any. The period and thresholds do
   * not narrow a row; the Work filters do.
   */
  protected subjectOf(
    query: ReportsQuery,
  ): { dimension: QuestFlowDaily["dimension"]; subject: string } | undefined {
    if (query.tag || query.priority || query.memberId) {
      return undefined;
    }
    const narrowed = [
      query.area !== undefined &&
        ({ dimension: "area", subject: query.area } as const),
      query.epicId !== undefined &&
        ({ dimension: "epic", subject: String(query.epicId) } as const),
      query.releaseId !== undefined &&
        ({ dimension: "release", subject: String(query.releaseId) } as const),
    ].filter((it) => !!it);
    if (narrowed.length > 1) {
      return undefined;
    }
    return narrowed[0] ?? { dimension: "project", subject: "" };
  }

  /**
   * The report's scope, with shelved quests and drafts put back: one shelved
   * today sat in a state before that, and `stateAt` is what leaves it out;
   * a draft is a band of the flow (#Q4377), where every other report leaves
   * it out.
   */
  protected async flowScope(
    projectId: number,
    query: ReportsQuery,
  ): Promise<PgQueryWhere<typeof quests.schema>> {
    const {
      shelvedAt: _shelved,
      draftAt: _draft,
      ...scope
    } = await this.reports.scopeOf(projectId, query);
    return scope;
  }

  /**
   * Pages quests with a `moved` history entry by primary key so `columnTimes`
   * stays under `db.unbounded-read` (#Q5489).
   */
  protected async readMovedColumns(scope: PgQueryWhere<typeof quests.schema>) {
    const out = [];
    let after: number | undefined;
    for (;;) {
      const page = await this.quests.findMany({
        where: {
          ...scope,
          history: { like: '%"moved"%' },
          ...(after !== undefined ? { id: { gt: after } } : {}),
        } as PgQueryWhere<typeof quests.schema>,
        columns: ["id", "history", "completedAt"],
        orderBy: { column: "id", direction: "asc" },
        limit: QuestFlowService.PAGE,
      });
      out.push(...page);
      if (page.length < QuestFlowService.PAGE) {
        return out;
      }
      after = page[page.length - 1]!.id;
    }
  }

  /**
   * The narrow columns of every quest in `where`, with `history` only on the
   * few whose past differs from their timestamps: it is the heavy column.
   * Paged by primary key so reconstruction and nightly snapshots stay under
   * `db.unbounded-read` (#Q5489).
   */
  protected async rows(where: PgQueryWhere<typeof quests.schema>) {
    const [rows, moved] = await Promise.all([
      this.readFlowRows(where),
      this.readFlowHistory(where),
    ]);
    const historyOf = new Map(moved.map((row) => [row.id, row.history]));
    return rows.map((row) => ({ ...row, history: historyOf.get(row.id) }));
  }

  protected async readFlowRows(where: PgQueryWhere<typeof quests.schema>) {
    const out = [];
    let after: number | undefined;
    for (;;) {
      const page = await this.quests.findMany({
        where: {
          ...where,
          ...(after !== undefined ? { id: { gt: after } } : {}),
        },
        columns: [
          "id",
          "projectId",
          "createdAt",
          "acceptedAt",
          "completedAt",
          "landingAt",
          "heldAt",
          "shelvedAt",
          "draftAt",
          "readyAt",
          "epicId",
          "releaseId",
          "area",
        ],
        orderBy: { column: "id", direction: "asc" },
        limit: QuestFlowService.PAGE,
      });
      out.push(...page);
      if (page.length < QuestFlowService.PAGE) {
        return out;
      }
      after = page[page.length - 1]!.id;
    }
  }

  protected async readFlowHistory(where: PgQueryWhere<typeof quests.schema>) {
    const out = [];
    let after: number | undefined;
    for (;;) {
      const page = await this.quests.findMany({
        where: {
          and: [
            where,
            ...(after !== undefined ? [{ id: { gt: after } }] : []),
            {
              or: [
                { history: { like: '%"held"%' } },
                { history: { like: '%"shelved"%' } },
                { history: { like: '%"unassigned"%' } },
                { history: { like: '%"stopped"%' } },
              ],
            },
          ],
        } as PgQueryWhere<typeof quests.schema>,
        columns: ["id", "history"],
        orderBy: { column: "id", direction: "asc" },
        limit: QuestFlowService.PAGE,
      });
      out.push(...page);
      if (page.length < QuestFlowService.PAGE) {
        return out;
      }
      after = page[page.length - 1]!.id;
    }
  }

  protected count(rows: QuestFlowRow[], day: string): QuestFlowCounts {
    const at = this.history.endOf(day);
    const counts = this.empty();
    for (const row of rows) {
      const state = this.history.stateAt(row, at);
      if (state) {
        counts[state] += 1;
      }
    }
    return counts;
  }

  protected empty(): QuestFlowCounts {
    return { draft: 0, todo: 0, inProgress: 0, onHold: 0, done: 0 };
  }
}
