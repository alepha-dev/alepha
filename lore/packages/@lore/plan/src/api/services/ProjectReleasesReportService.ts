import {
  ReportsPages,
  type ReportsPeriod,
  ReportsPeriods,
} from "@lore/core/api";
import type { ReportsQuery, ReportsReleases } from "@lore/core/schemas";
import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $repository } from "alepha/orm";

import { epics } from "../entities/epics.ts";
import { quests } from "../entities/quests.ts";
import { releases } from "../entities/releases.ts";
import { ProjectReportsService } from "./ProjectReportsService.ts";
import {
  type ReportCompletedQuest,
  ReportQuestReads,
} from "./ReportQuestReads.ts";

/**
 * The Releases tab's report (#Q5975): what each release holds, how long it
 * stayed open, and the epics behind it.
 *
 * A published release answers with the counts frozen on it when it was
 * published; an open one is counted.
 */
export class ProjectReleasesReportService {
  protected readonly epics = $repository(epics);
  protected readonly quests = $repository(quests);
  protected readonly releases = $repository(releases);
  protected readonly reports = $inject(ProjectReportsService);
  protected readonly pages = $inject(ReportsPages);
  protected readonly reads = $inject(ReportQuestReads);
  protected readonly periods = $inject(ReportsPeriods);
  protected readonly dt = $inject(DateTimeProvider);

  /**
   * How many published releases the chart draws, and rows each list carries.
   */
  protected readonly recent = 14;
  protected readonly top = 40;

  async report(
    projectId: number,
    query: ReportsQuery,
  ): Promise<ReportsReleases> {
    const [releaseRows, epicRows, tallies] = await Promise.all([
      this.readReleases(projectId),
      this.readEpics(projectId),
      this.tallies(projectId),
    ]);
    const rows = releaseRows.map((row) => {
      const tally = tallies.get(row.id) ?? { done: 0, total: 0 };
      return {
        id: row.id,
        name: row.tag ?? row.title,
        createdAt: row.createdAt,
        releasedAt: row.releasedAt,
        draft: !!row.draftAt,
        isDefault: !!row.defaultSince,
        done: row.releasedAt ? (row.completed ?? tally.done) : tally.done,
        total: row.releasedAt ? (row.total ?? tally.total) : tally.total,
      };
    });
    const period = this.periods.resolve(
      query,
      rows.map((row) => row.createdAt).toSorted()[0],
    );
    const published = rows
      .filter((row) => row.releasedAt)
      .toSorted((a, b) => b.releasedAt!.localeCompare(a.releasedAt!));
    const inPeriod = published.filter((row) =>
      this.periods.isNow(period, row.releasedAt),
    );
    const before = published.filter((row) =>
      this.periods.isBefore(period, row.releasedAt),
    );
    const open = rows
      .filter((row) => !row.releasedAt)
      .toSorted(
        (a, b) =>
          Number(b.isDefault) - Number(a.isDefault) ||
          Number(a.draft) - Number(b.draft) ||
          a.id - b.id,
      );
    const picked = rows.find((row) => row.id === query.releaseId);
    // A draft is planned for later, never the one being worked on (#Q6382).
    const current = picked ?? open.find((row) => !row.draft);
    const listed = picked
      ? [picked]
      : [...open, ...inPeriod, ...before].slice(0, this.top);

    const done = listed.length
      ? await this.reads.completed(
          {
            ...(await this.reports.scopeOf(projectId, {})),
            releaseId: { inArray: listed.map((row) => row.id) },
          },
          undefined,
          this.dt.nowISOString(),
        )
      : [];
    const cycles = (releaseId: number) =>
      done.flatMap((row) =>
        row.releaseId === releaseId && row.cycle !== undefined
          ? [row.cycle]
          : [],
      );

    const epicScope = picked
      ? epicRows.filter((row) => row.releaseId === picked.id)
      : epicRows;
    const epicsDone = epicScope.filter(
      (row) =>
        row.completedAt &&
        (picked || this.periods.isNow(period, row.completedAt)),
    );
    const now = this.dt.nowISOString();
    const summary = (row: (typeof rows)[number]) => ({
      id: row.id,
      name: row.name,
      ...(row.releasedAt ? { releasedAt: row.releasedAt } : {}),
      ...(row.draft ? { draft: true } : {}),
      done: row.done,
      total: row.total,
    });
    const largest = inPeriod.toSorted((a, b) => b.done - a.done)[0];

    return {
      period: this.periods.resource(period),
      ...(current ? { release: summary(current) } : {}),
      ...(picked
        ? {
            picked: {
              cycle: { value: this.periods.median(cycles(picked.id)) },
              cycleP85: this.periods.p85(cycles(picked.id)),
              done: this.cumulative(done),
            },
          }
        : {}),
      published: this.periods.figure(
        period,
        published,
        (row) => row.releasedAt,
      ),
      ...(published[0] ? { latest: published[0].name } : {}),
      size: {
        value: this.periods.median(inPeriod.map((row) => row.done)),
        previous: this.periods.median(before.map((row) => row.done)),
        series: inPeriod.toReversed().map((row) => ({
          date: row.releasedAt!.slice(0, 10),
          value: row.done,
        })),
      },
      ...(largest
        ? { largest: { name: largest.name, quests: largest.done } }
        : {}),
      epicsCompleted: picked
        ? { value: epicsDone.length }
        : this.periods.figure(period, epicRows, (row) => row.completedAt),
      epicMinutes: this.periods.median(
        epicsDone.flatMap((row) =>
          row.startedAt
            ? [this.periods.minutes(row.startedAt, row.completedAt!)]
            : [],
        ),
      ),
      recent: published
        .slice(0, this.recent)
        .toReversed()
        .map((row) => ({ id: row.id, name: row.name, quests: row.done })),
      epics: await this.epicList(period, epicScope, !!picked, now),
      releases: listed.map((row) => ({
        ...summary(row),
        epics: epicRows.filter((epic) => epic.releaseId === row.id).length,
        minutes: this.periods.minutes(row.createdAt, row.releasedAt ?? now),
        cycle: this.periods.median(cycles(row.id)),
      })),
    };
  }

  /**
   * The release the work goes to now, and how far it is: the default one, or
   * the first still open.
   */
  async next(
    projectId: number,
  ): Promise<{ name: string; done: number; total: number } | undefined> {
    const [release] = await this.releases.findMany({
      where: {
        projectId: { eq: projectId },
        releasedAt: { isNull: true },
        draftAt: { isNull: true },
      },
      columns: ["id", "tag", "title"],
      orderBy: [
        { column: "defaultSince", direction: "asc" },
        { column: "id", direction: "asc" },
      ],
      limit: 1,
    });
    if (!release) {
      return undefined;
    }
    const tally = (await this.tallies(projectId, release.id)).get(release.id);
    return {
      name: release.tag ?? release.title,
      done: tally?.done ?? 0,
      total: tally?.total ?? 0,
    };
  }

  /**
   * How many of a release's quests were done at the end of each point, from
   * its first to its last.
   */
  protected cumulative(
    rows: ReportCompletedQuest[],
  ): NonNullable<ReportsReleases["picked"]>["done"] {
    const days = rows.map((row) => row.completedAt).toSorted();
    if (days.length === 0) {
      return { grain: "day", points: [] };
    }
    const own = this.periods.resolve({ from: days[0], to: days.at(-1) });
    let total = 0;
    return {
      grain: own.grain,
      points: this.periods
        .series(own, rows, (row) => row.completedAt)
        .map((point) => {
          total += point.value ?? 0;
          return { date: point.date, value: total };
        }),
    };
  }

  /**
   * The epics running now and those the period completed, or every one of a
   * picked release.
   */
  protected async epicList(
    period: ReportsPeriod,
    scope: Awaited<ReturnType<ProjectReleasesReportService["readEpics"]>>,
    whole: boolean,
    now: string,
  ): Promise<ReportsReleases["epics"]> {
    const running = (row: (typeof scope)[number]) =>
      !row.completedAt && !!row.startedAt;
    const listed = scope
      .filter(
        (row) =>
          whole || running(row) || this.periods.isNow(period, row.completedAt),
      )
      .toSorted(
        (a, b) =>
          Number(running(b)) - Number(running(a)) ||
          (b.completedAt ?? "").localeCompare(a.completedAt ?? ""),
      )
      .slice(0, this.top);
    if (listed.length === 0) {
      return [];
    }
    const counts = await this.quests.aggregate({
      select: {
        epicId: true,
        id: { count: true },
        completedAt: { count: true },
      },
      where: {
        epicId: { inArray: listed.map((row) => row.id) },
        shelvedAt: { isNull: true },
      },
      groupBy: ["epicId"],
    });
    const tally = new Map(counts.map((row) => [Number(row.epicId), row]));
    return listed.map((row) => ({
      number: row.number,
      title: row.title,
      status: row.status,
      done: Number(tally.get(row.id)?.completedAt.count ?? 0),
      total: Number(tally.get(row.id)?.id.count ?? 0),
      ...(row.startedAt
        ? {
            minutes: this.periods.minutes(
              row.startedAt,
              row.completedAt ?? now,
            ),
          }
        : {}),
    }));
  }

  protected readReleases(projectId: number) {
    return this.pages.all((after) =>
      this.releases.findMany({
        where: { projectId: { eq: projectId }, ...after },
        columns: [
          "id",
          "tag",
          "title",
          "createdAt",
          "releasedAt",
          "draftAt",
          "defaultSince",
          "completed",
          "total",
        ],
        orderBy: { column: "id", direction: "asc" },
        limit: this.pages.size,
      }),
    );
  }

  protected readEpics(projectId: number) {
    return this.pages.all((after) =>
      this.epics.findMany({
        where: {
          projectId: { eq: projectId },
          status: { ne: "draft" },
          ...after,
        },
        columns: [
          "id",
          "number",
          "title",
          "status",
          "startedAt",
          "completedAt",
          "releaseId",
        ],
        orderBy: { column: "id", direction: "asc" },
        limit: this.pages.size,
      }),
    );
  }

  /**
   * What each release holds, and how much of it is done.
   */
  protected async tallies(projectId: number, releaseId?: number) {
    const rows = await this.quests.aggregate({
      select: {
        releaseId: true,
        id: { count: true },
        completedAt: { count: true },
      },
      where: {
        projectId: { eq: projectId },
        releaseId:
          releaseId === undefined ? { isNotNull: true } : { eq: releaseId },
        shelvedAt: { isNull: true },
      },
      groupBy: ["releaseId"],
    });
    return new Map(
      rows.map((row) => [
        Number(row.releaseId),
        {
          total: Number(row.id.count),
          done: Number(row.completedAt.count),
        },
      ]),
    );
  }
}
