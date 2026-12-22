import { ReportsPeriods } from "@lore/core/api";
import type { ReportsFlow, ReportsQuery } from "@lore/core/schemas";
import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $repository } from "alepha/orm";

import { releases } from "../entities/releases.ts";
import { ProjectReportsService } from "./ProjectReportsService.ts";
import {
  type ReportCompletedQuest,
  ReportQuestReads,
} from "./ReportQuestReads.ts";

/**
 * The Flow tab's report (#Q5974): how fast work moves, what it is made of, and
 * the open quests as they stand. Backlog is part of it: what is open is the
 * other half of the same question.
 *
 * Medians and p85 throughout, never means: one quest forgotten for a month
 * would otherwise be the figure.
 */
export class ProjectFlowReportService {
  protected readonly releases = $repository(releases);
  protected readonly reports = $inject(ProjectReportsService);
  protected readonly reads = $inject(ReportQuestReads);
  protected readonly periods = $inject(ReportsPeriods);
  protected readonly dt = $inject(DateTimeProvider);

  /**
   * The upper edge of each spread bucket, in minutes. The last one is open.
   */
  protected readonly edges = [
    ["under5m", 5],
    ["under15m", 15],
    ["under30m", 30],
    ["under1h", 60],
    ["under4h", 240],
    ["under1d", 1440],
    ["over1d", Number.POSITIVE_INFINITY],
  ] as const;

  /**
   * How many rows a ranking and a list carry.
   */
  protected readonly top = 50;

  async report(projectId: number, query: ReportsQuery): Promise<ReportsFlow> {
    const open = this.reads.open(await this.reports.scopeOf(projectId, query));
    return this.reportOn(projectId, query, open);
  }

  /**
   * {@link report}, and the open quests of the same scope that hold up the
   * most others, from one read of the open quests (#Q5954).
   */
  async reportWithBlockers(
    projectId: number,
    query: ReportsQuery,
    limit: number,
  ): Promise<{ flow: ReportsFlow; blockers: ReportBlocker[] }> {
    const open = this.reads.open(await this.reports.scopeOf(projectId, query));
    const [flow, rows] = await Promise.all([
      this.reportOn(projectId, query, open),
      open,
    ]);
    return { flow, blockers: this.blockers(rows, limit) };
  }

  protected async reportOn(
    projectId: number,
    query: ReportsQuery,
    opened: ReturnType<ReportQuestReads["open"]>,
  ): Promise<ReportsFlow> {
    const scope = await this.reports.scopeOf(projectId, query);
    const [createdDays, completedDays, open] = await Promise.all([
      this.reports.createdByDay(projectId, query),
      this.reports.completedByDay(projectId, query),
      opened,
    ]);
    const earliest = createdDays.map((row) => row.date).toSorted()[0];
    const period = this.periods.resolve(query, earliest);
    const rows = await this.reads.completed(
      scope,
      this.periods.since(period),
      period.to,
    );

    const doneAt = (row: ReportCompletedQuest) => row.completedAt;
    const done = rows.filter((row) => this.periods.isNow(period, doneAt(row)));
    const before = rows.filter((row) =>
      this.periods.isBefore(period, doneAt(row)),
    );
    const cycles = (list: ReportCompletedQuest[]) =>
      list.flatMap((row) => (row.cycle === undefined ? [] : [row.cycle]));
    const leads = (list: ReportCompletedQuest[]) => list.map((row) => row.lead);

    const beforeSpread = period.previous
      ? this.periods.spread(this.edges, cycles(before))
      : undefined;
    const accepted = open.filter((row) => row.acceptedAt);
    const waiting = open.filter((row) => !row.acceptedAt);

    return {
      period: this.periods.resource(period),
      completed: this.periods.figure(period, rows, doneAt),
      created: this.periods.days(period, createdDays),
      cycle: this.periods.figure(period, rows, doneAt, (list) =>
        this.periods.median(cycles(list)),
      ),
      cycleP85: this.periods.p85(cycles(done)),
      lead: this.periods.figure(period, rows, doneAt, (list) =>
        this.periods.median(leads(list)),
      ),
      leadP85: this.periods.p85(leads(done)),
      open: {
        value: open.length,
        series: this.periods.standing(period, createdDays, completedDays),
      },
      inProgress: accepted.length,
      toDo: waiting.length,
      by: {
        area: this.shares(done, (row) => row.area || ""),
        release: await this.releaseShares(done),
        priority: this.shares(done, (row) => row.priority),
        size: this.shares(done, (row) => String(row.size)),
        tag: this.shares(done, (row) => row.tags),
      },
      spread: this.periods
        .spread(this.edges, cycles(done))
        .map(({ key, count }, index) => ({
          key,
          quests: count,
          ...(beforeSpread ? { before: beforeSpread[index]!.count } : {}),
        })),
      quests: {
        inProgress: this.oldest(accepted, (row) => row.acceptedAt!),
        slowest: done
          .filter((row) => row.cycle !== undefined)
          .toSorted((a, b) => b.cycle! - a.cycle!)
          .slice(0, this.top)
          .map((row) => ({
            shortId: row.shortId,
            title: row.title,
            priority: row.priority,
            size: row.size,
            minutes: row.cycle!,
          })),
        toDo: this.oldest(waiting, (row) => row.createdAt),
      },
    };
  }

  protected blockers(
    open: Awaited<ReturnType<ReportQuestReads["open"]>>,
    limit: number,
  ): ReportBlocker[] {
    return this.periods
      .groups(open, (row) => row.dependsOn)
      .flatMap((group) => {
        const quest = open.find((row) => row.id === group.key);
        return quest
          ? [
              {
                shortId: quest.shortId,
                title: quest.title,
                blocks: group.rows.length,
              },
            ]
          : [];
      })
      .slice(0, limit);
  }

  protected shares(
    rows: ReportCompletedQuest[],
    keysOf: (row: ReportCompletedQuest) => string | string[],
  ): ReportsFlow["by"]["area"] {
    return this.periods
      .groups(rows, keysOf)
      .slice(0, this.top)
      .map((group) => {
        const minutes = this.periods.median(
          group.rows.flatMap((row) =>
            row.cycle === undefined ? [] : [row.cycle],
          ),
        );
        return {
          key: group.key,
          quests: group.rows.length,
          ...(minutes === undefined ? {} : { minutes }),
        };
      });
  }

  /**
   * By release, each under its tag: the ranking's key is the id the filter
   * takes, which names nothing.
   */
  protected async releaseShares(
    rows: ReportCompletedQuest[],
  ): Promise<ReportsFlow["by"]["release"]> {
    const shares = this.shares(rows, (row) =>
      row.releaseId === undefined ? "" : String(row.releaseId),
    );
    const ids = shares.flatMap((row) => (row.key ? [Number(row.key)] : []));
    if (ids.length === 0) {
      return shares;
    }
    const found = await this.releases.findMany({
      where: { id: { inArray: ids } },
      columns: ["id", "tag"],
      limit: ids.length,
    });
    const tagOf = new Map(found.map((row) => [String(row.id), row.tag]));
    return shares.map((row) => {
      const label = tagOf.get(row.key);
      return label ? { ...row, label } : row;
    });
  }

  protected oldest(
    rows: Awaited<ReturnType<ReportQuestReads["open"]>>,
    since: (row: (typeof rows)[number]) => string,
  ): ReportsFlow["quests"]["toDo"] {
    const now = this.dt.nowISOString();
    return rows
      .toSorted((a, b) => since(a).localeCompare(since(b)))
      .slice(0, this.top)
      .map((row) => {
        const state = row.landingAt
          ? ("landing" as const)
          : row.reviewAt
            ? ("review" as const)
            : row.heldAt
              ? ("held" as const)
              : undefined;
        return {
          shortId: row.shortId,
          title: row.title,
          priority: row.priority,
          size: row.size,
          minutes: this.periods.minutes(since(row), now),
          ...(state ? { state } : {}),
        };
      });
  }
}

/**
 * An open quest others wait for.
 */
export interface ReportBlocker {
  shortId: number;
  title: string;
  blocks: number;
}
