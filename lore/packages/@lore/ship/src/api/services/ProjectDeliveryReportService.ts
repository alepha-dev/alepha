import {
  ErrorForwardRegistry,
  ReportsPages,
  type ReportsPeriod,
  ReportsPeriods,
} from "@lore/core/api";
import type { ReportsDelivery, ReportsQuery } from "@lore/core/schemas";
import { $inject } from "alepha";
import { $repository, SqlExpressionProvider } from "alepha/orm";

import { deployments } from "../entities/deployments.ts";
import { projectErrors } from "../entities/projectErrors.ts";

/**
 * The Delivery tab's report (#Q5978): the deploys that ended, per app, and the
 * errors from their first report to the quest that fixed them.
 */
export class ProjectDeliveryReportService {
  protected readonly deployments = $repository(deployments);
  protected readonly projectErrors = $repository(projectErrors);
  protected readonly forwards = $inject(ErrorForwardRegistry);
  protected readonly pages = $inject(ReportsPages);
  protected readonly periods = $inject(ReportsPeriods);
  protected readonly sqlx = $inject(SqlExpressionProvider);

  /**
   * How many rows a ranking and a list carry.
   */
  protected readonly top = 50;

  async report(
    projectId: number,
    query: ReportsQuery,
  ): Promise<ReportsDelivery> {
    const { period, errors } = await this.readPeriod(projectId, query);
    const runs = await this.readDeployments(projectId, period);

    const ranAt = (row: { createdAt: string }) => row.createdAt;
    const failed = (row: { status: string }) => row.status === "failed";
    const now = runs.filter((row) => this.periods.isNow(period, row.createdAt));
    const minutes = (rows: typeof runs) =>
      this.periods.median(
        rows.flatMap((row) =>
          row.startedAt && row.finishedAt
            ? [this.periods.minutes(row.startedAt, row.finishedAt)]
            : [],
        ),
      );
    const fixedAt = (row: ReportError) => row.fixedAt;
    const open = errors.filter((row) => row.state === "open");

    return {
      period: this.periods.resource(period),
      deploys: this.periods.figure(period, runs, ranAt),
      failed: now.filter(failed).length,
      results: {
        succeeded: this.periods.series(
          period,
          runs.filter((row) => !failed(row)),
          ranAt,
        ),
        failed: this.periods.series(period, runs.filter(failed), ranAt),
      },
      ...this.errorFigures(period, errors),
      toFix: this.periods.figure(period, errors, fixedAt, (rows) =>
        this.periods.median(
          rows.flatMap((row) =>
            row.fixedAt
              ? [this.periods.minutes(row.firstSeenAt, row.fixedAt)]
              : [],
          ),
        ),
      ),
      open: {
        count: open.length,
        ...(open.length
          ? { since: open.map((row) => row.firstSeenAt).toSorted()[0] }
          : {}),
      },
      apps: this.periods
        .groups(now, (row) => row.app)
        .slice(0, this.top)
        .map((group) => ({
          app: group.key,
          deploys: group.rows.length,
          failed: group.rows.filter(failed).length,
          minutes: minutes(group.rows),
        })),
      errors: {
        open: this.mostSeen(open),
        seen: this.mostSeen(
          errors.filter((row) => this.periods.isNow(period, row.lastSeenAt)),
        ),
      },
    };
  }

  /**
   * What the Overview tab says of it: the deploys counted by the database, a
   * day at a time, since a busy project's run to thousands (#Q5954).
   */
  async summary(
    projectId: number,
    query: ReportsQuery,
  ): Promise<ReportDeliverySummary> {
    const { period, errors } = await this.readPeriod(projectId, query);
    const days = await this.countDeployments(projectId, period);
    const open = errors.filter((row) => row.state === "open");
    return {
      deploys: this.periods.dayFigure(period, days),
      failed: days
        .filter(
          (row) =>
            row.status === "failed" &&
            this.periods.isNow(period, this.periods.dayAt(row.date)),
        )
        .reduce((total, row) => total + row.count, 0),
      ...this.errorFigures(period, errors),
      open: open.length,
      errors: this.mostSeen(open),
    };
  }

  /**
   * The period of `query`, and the project's errors in its scope. "All time"
   * starts at the first of either, so only then is the first deploy read.
   */
  protected async readPeriod(
    projectId: number,
    query: ReportsQuery,
  ): Promise<{ period: ReportsPeriod; errors: ReportError[] }> {
    const [every, [first]] = await Promise.all([
      this.readErrors(projectId),
      query.from
        ? []
        : this.deployments.findMany({
            where: { projectId: { eq: projectId } },
            columns: ["createdAt"],
            orderBy: { column: "createdAt", direction: "asc" },
            limit: 1,
          }),
    ]);
    const period = this.periods.resolve(
      query,
      [...every.map((row) => row.firstSeenAt), first?.createdAt]
        .filter((at) => at !== undefined)
        .toSorted()[0],
    );
    return {
      period,
      errors: every.filter(
        (row) => query.type === undefined || row.type === query.type,
      ),
    };
  }

  protected errorFigures(period: ReportsPeriod, errors: ReportError[]) {
    return {
      opened: this.periods.figure(period, errors, (row) => row.firstSeenAt),
      fixed: this.periods.figure(period, errors, (row) => row.fixedAt),
    };
  }

  protected mostSeen(rows: ReportError[]): ReportsDelivery["errors"]["open"] {
    return rows
      .toSorted((a, b) => b.count - a.count)
      .slice(0, this.top)
      .map(({ id, name, message, count, state }) => ({
        id,
        name,
        message,
        count,
        state,
      }));
  }

  /**
   * {@link readDeployments}, counted per UTC day and result.
   */
  protected async countDeployments(projectId: number, period: ReportsPeriod) {
    const rows = await this.deployments.aggregate({
      select: {
        date: { expr: this.sqlx.dateDay(this.deployments.table.createdAt) },
        status: true,
        runs: { count: { column: "id" } },
      },
      where: this.endedWithin(projectId, period),
      groupBy: ["date", "status"],
    });
    return rows.map((row) => ({
      date: String(row.date),
      status: row.status,
      count: row.runs.count,
    }));
  }

  protected endedWithin(projectId: number, period: ReportsPeriod) {
    return {
      projectId: { eq: projectId },
      status: { inArray: ["succeeded" as const, "failed" as const] },
      createdAt: { gte: this.periods.since(period), lte: period.to },
    };
  }

  /**
   * The runs that ended. A running one is neither.
   */
  protected async readDeployments(projectId: number, period: ReportsPeriod) {
    return await this.pages.allByUuid((after) =>
      this.deployments.findMany({
        where: {
          ...this.endedWithin(projectId, period),
          ...after,
        },
        columns: [
          "id",
          "app",
          "status",
          "createdAt",
          "startedAt",
          "finishedAt",
        ],
        orderBy: { column: "id", direction: "asc" },
        limit: this.pages.size,
      }),
    );
  }

  /**
   * Every error of the project, with what became of it. An error reported
   * again after its quest was done is open again: its status says so.
   */
  protected async readErrors(projectId: number): Promise<ReportError[]> {
    const [rows, forwarded] = await Promise.all([
      this.pages.all((after) =>
        this.projectErrors.findMany({
          where: { projectId: { eq: projectId }, ...after },
          columns: [
            "id",
            "name",
            "message",
            "count",
            "status",
            "firstSeenAt",
            "lastSeenAt",
            "violation",
          ],
          orderBy: { column: "id", direction: "asc" },
          limit: this.pages.size,
        }),
      ),
      this.forwards.forwardedProjectErrors(projectId),
    ]);
    const questOf = new Map(forwarded.map((row) => [row.errorId, row]));
    return rows.map((row) => {
      const isOpen = row.status === "open";
      const quest = questOf.get(row.id);
      const fixedAt = isOpen ? undefined : quest?.completedAt;
      return {
        id: row.id,
        name: row.violation?.rule ?? row.name,
        message: (row.message.split("\n")[0] ?? "").slice(0, 200),
        count: row.count,
        firstSeenAt: row.firstSeenAt,
        lastSeenAt: row.lastSeenAt,
        type: row.violation ? "rule" : "crash",
        state: isOpen
          ? "open"
          : fixedAt
            ? "fixed"
            : row.status.startsWith("quest:")
              ? "quest"
              : "resolved",
        ...(fixedAt ? { fixedAt } : {}),
      };
    });
  }
}

export interface ReportDeliverySummary extends Pick<
  ReportsDelivery,
  "deploys" | "failed" | "opened" | "fixed"
> {
  /**
   * How many errors are open.
   */
  open: number;
  /**
   * The open errors seen most.
   */
  errors: ReportsDelivery["errors"]["open"];
}

interface ReportError {
  id: number;
  name: string;
  message: string;
  count: number;
  firstSeenAt: string;
  lastSeenAt: string;
  type: "crash" | "rule";
  state: ReportsDelivery["errors"]["open"][number]["state"];
  fixedAt?: string;
}
