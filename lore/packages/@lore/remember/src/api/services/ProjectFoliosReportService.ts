import {
  ReportsPages,
  type ReportsPeriod,
  ReportsPeriods,
} from "@lore/core/api";
import {
  folioLinks,
  type ReportsFigure,
  type ReportsFolios,
  type ReportsQuery,
} from "@lore/core/schemas";
import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $repository, sql } from "alepha/orm";

import { folioDirectories } from "../entities/folioDirectories.ts";
import { folioRevisions } from "../entities/folioRevisions.ts";
import { folios } from "../entities/folios.ts";

/**
 * The Folios tab's report (#Q5980): how the project's memory is kept.
 *
 * Reads metadata only: never a folio's content, which a protected folio holds
 * encrypted, and never `contentSnapshot`, the heavy column of revisions.
 */
export class ProjectFoliosReportService {
  protected readonly folios = $repository(folios);
  protected readonly revisions = $repository(folioRevisions);
  protected readonly directories = $repository(folioDirectories);
  protected readonly links = $repository(folioLinks);
  protected readonly pages = $inject(ReportsPages);
  protected readonly periods = $inject(ReportsPeriods);
  protected readonly dt = $inject(DateTimeProvider);

  /**
   * How many rows a ranking and a list carry.
   */
  protected readonly top = 50;

  async report(projectId: number, query: ReportsQuery): Promise<ReportsFolios> {
    const [rows, directories, inbound] = await Promise.all([
      this.readFolios(projectId),
      this.pages.allByUuid((after) =>
        this.directories.findMany({
          where: { projectId: { eq: projectId }, ...after },
          columns: ["id", "name", "parentId"],
          orderBy: { column: "id", direction: "asc" },
          limit: this.pages.size,
        }),
      ),
      this.readInbound(projectId),
    ]);
    const period = this.periods.resolve(
      query,
      rows.map((row) => row.createdAt).toSorted()[0],
    );
    const revisions = await this.readRevisions(projectId, period);

    const now = this.dt.nowISOString();
    const days = (at: string) => this.periods.minutes(at, now) / 1440;
    const staleDays = query.staleDays ?? 90;
    const stale = rows
      .filter((row) => days(row.updatedAt) > staleDays)
      .toSorted(
        (a, b) =>
          Number(b.pinned) - Number(a.pinned) ||
          a.updatedAt.localeCompare(b.updatedAt),
      );
    const unlinked = rows
      .filter((row) => !row.pinned && !inbound.has(row.id))
      .toSorted((a, b) => a.updatedAt.localeCompare(b.updatedAt));
    const ref = ({ shortId, title }: { shortId: number; title: string }) => ({
      shortId,
      title,
    });
    const directoryOf = this.directoryNames(directories);

    return {
      period: this.periods.resource(period),
      total: rows.length,
      created: this.periods.figure(period, rows, (row) => row.createdAt),
      revised: this.periods.figure(period, revisions, (row) => row.at),
      stale: { count: stale.length, days: staleDays },
      unlinked: unlinked.length,
      directories: this.periods
        .groups(rows, (row) => directoryOf(row.directoryId) ?? "")
        .slice(0, this.top)
        .map((group) => ({
          ...(group.key ? { name: group.key } : {}),
          folios: group.rows.length,
        })),
      linked: rows
        .flatMap((row) => {
          const links = inbound.get(row.id);
          return links ? [{ ...ref(row), links }] : [];
        })
        .toSorted((a, b) => b.links - a.links)
        .slice(0, this.top),
      tidy: {
        stale: stale
          .slice(0, this.top)
          .map((row) => ({ ...ref(row), days: days(row.updatedAt) })),
        unlinked: unlinked.slice(0, this.top).map(ref),
      },
    };
  }

  /**
   * How many folios there are, and those the period wrote.
   */
  async written(
    projectId: number,
    query: ReportsQuery,
  ): Promise<{ total: number; created: ReportsFigure }> {
    const rows = await this.pages.allByUuid((after) =>
      this.folios.findMany({
        where: { projectId: { eq: projectId }, ...after },
        columns: ["id", "createdAt"],
        orderBy: { column: "id", direction: "asc" },
        limit: this.pages.size,
      }),
    );
    const period = this.periods.resolve(
      query,
      rows.map((row) => row.createdAt).toSorted()[0],
    );
    return {
      total: rows.length,
      created: this.periods.figure(period, rows, (row) => row.createdAt),
    };
  }

  protected async readFolios(projectId: number) {
    return await this.pages.allByUuid((after) =>
      this.folios.findMany({
        where: { projectId: { eq: projectId }, ...after },
        columns: [
          "id",
          "shortId",
          "title",
          "createdAt",
          "updatedAt",
          "pinned",
          "directoryId",
        ],
        orderBy: { column: "id", direction: "asc" },
        limit: this.pages.size,
      }),
    );
  }

  /**
   * How many links point at each folio that has one.
   */
  protected async readInbound(projectId: number): Promise<Map<string, number>> {
    const counts = await this.links.aggregate({
      // `toId` is text, holding ids from several tables; `folios.id` is a
      // uuid on Postgres, which has no `uuid = text`. An uncorrelated IN
      // subquery casts each project folio's id once and probes the covering
      // `folio_links_to_id_idx` instead of a quadratic correlated EXISTS
      // (#Q4974), and `GROUP BY to_id` avoids fetching every link row
      // (#Q5489).
      select: {
        toId: true,
        id: { count: true },
      },
      where: sql`${this.links.table.toId} IN (SELECT CAST(${this.folios.table.id} AS TEXT) FROM ${this.folios.table} WHERE ${this.folios.table.projectId} = ${projectId} AND ${this.folios.table.deletedAt} IS NULL)`,
      groupBy: ["toId"],
    });
    return new Map(counts.map((row) => [row.toId, Number(row.id.count)]));
  }

  /**
   * The revisions of both periods. A folio's first version is its creation,
   * which `created` counts.
   */
  protected async readRevisions(projectId: number, period: ReportsPeriod) {
    return await this.pages.allByUuid((after) =>
      this.revisions.findMany({
        where: {
          at: { gte: this.periods.since(period), lte: period.to },
          action: { ne: "create" },
          ...after,
          exists: this.folios.subquery({
            id: { eq: this.revisions.table.folioId },
            projectId: { eq: projectId },
          }),
        },
        columns: ["id", "at"],
        orderBy: { column: "id", direction: "asc" },
        limit: this.pages.size,
      }),
    );
  }

  /**
   * The top-level directory a folio is under, as `FoliosByDirectoryMetric`
   * folds it, or nothing at the root.
   */
  protected directoryNames(
    directories: Array<{ id: string; name: string; parentId?: string }>,
  ): (id?: string) => string | undefined {
    const byId = new Map(directories.map((dir) => [dir.id, dir]));
    return (id) => {
      let current = id ? byId.get(id) : undefined;
      // Bounded by the directory count: a cycle can never spin forever.
      for (let hops = 0; current && hops < directories.length; hops += 1) {
        const parent = current.parentId
          ? byId.get(current.parentId)
          : undefined;
        if (!parent) {
          break;
        }
        current = parent;
      }
      return current?.name;
    };
  }
}
