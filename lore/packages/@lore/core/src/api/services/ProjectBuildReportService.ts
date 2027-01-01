import { $inject } from "alepha";
import { $repository } from "alepha/orm";

import { type BuildReport, buildReports } from "../entities/buildReports.ts";
import type { BuildReportApp } from "../schemas/buildReportAppSchema.ts";
import {
  REPORTS_BUILD_PHASES,
  type ReportsBuild,
  type ReportsBuildPhase,
  type ReportsBuildSizes,
} from "../schemas/reportsBuildSchema.ts";
import type { ReportsFigure } from "../schemas/reportsFigureSchema.ts";
import type { ReportsQuery } from "../schemas/reportsQuerySchema.ts";
import {
  type ReportsFold,
  type ReportsPeriod,
  ReportsPeriods,
} from "./ReportsPeriods.ts";

/**
 * The Reports Build tab (#Q6818): a period's sizes and durations, read from
 * the build reports of ONE branch.
 *
 * A figure is a level, not a count: a period, or a point of its axis, is worth
 * what its newest run measured.
 */
export class ProjectBuildReportService {
  /**
   * A project keeps 500 reports unless its plan says otherwise.
   */
  protected static readonly MAX_REPORTS = 2000;

  protected readonly reports = $repository(buildReports);
  protected readonly periods = $inject(ReportsPeriods);

  protected readonly at = (row: BuildReport): string =>
    this.periods.dayAt(row.day);

  async report(projectId: number, query: ReportsQuery): Promise<ReportsBuild> {
    const days = await this.reports.findMany({
      where: { projectId: { eq: projectId } },
      columns: ["branch", "day"],
      orderBy: [{ column: "day", direction: "desc" }],
      limit: ProjectBuildReportService.MAX_REPORTS,
    });
    const branches = [...new Set(days.map((it) => it.branch))];
    // As Quality reads it: `main` unless asked, and the newest branch of a
    // project that never pushed from `main`.
    const branch =
      query.branch ?? (branches.includes("main") ? "main" : branches[0]);
    const earliest = days.findLast((it) => it.branch === branch)?.day;
    const period = this.periods.resolve(
      query,
      earliest && this.periods.dayAt(earliest),
    );
    const rows = branch ? await this.rowsOf(projectId, branch, period) : [];

    const apps = [
      ...new Set(
        rows.flatMap((row) =>
          row.apps.filter((app) => this.isSized(app)).map((app) => app.app),
        ),
      ),
    ];
    const app = query.app ?? apps[0];
    const inPeriod = rows.filter((row) =>
      this.periods.isNow(period, this.at(row)),
    );
    const latest = inPeriod[0];
    // The period before counts only where the same machine measured it.
    const comparable = latest
      ? rows.filter((row) => row.machine === latest.machine)
      : [];

    return {
      period: this.periods.resource(period),
      branches,
      ...(branch ? { branch } : {}),
      apps,
      ...(app ? { app } : {}),
      ...(latest ? { pushedAt: latest.updatedAt } : {}),
      ...(latest?.machine ? { machine: latest.machine } : {}),
      ...(app && apps.length > 0
        ? { sizes: this.sizes(period, rows, app) }
        : {}),
      verify: this.figure(period, comparable, (row) => this.minutes(row)),
      phases: this.phases(period, inPeriod, comparable),
      packed: this.figure(period, rows, (row) => this.packed(row)),
      runs: inPeriod.map((row) => ({
        id: row.id,
        day: row.day,
        commitSha: row.commitSha,
        machine: row.machine ?? undefined,
        duration: this.minutes(row),
        packed: this.packed(row),
      })),
    };
  }

  /**
   * Newest first.
   */
  protected rowsOf(
    projectId: number,
    branch: string,
    period: ReportsPeriod,
  ): Promise<BuildReport[]> {
    return this.reports.findMany({
      where: {
        projectId: { eq: projectId },
        branch: { eq: branch },
        day: {
          gte: this.periods.since(period).slice(0, 10),
          lte: period.to.slice(0, 10),
        },
      },
      orderBy: [{ column: "day", direction: "desc" }],
      limit: ProjectBuildReportService.MAX_REPORTS,
    });
  }

  protected sizes(
    period: ReportsPeriod,
    rows: BuildReport[],
    name: string,
  ): ReportsBuildSizes {
    // A run that did not build the app says nothing of it.
    const built = rows.filter((row) => this.mainBuild(row, name));
    const of = (key: keyof ReportsBuildSizes) =>
      this.figure(period, built, (row) => this.mainBuild(row, name)?.[key]);
    return {
      clientJs: of("clientJs"),
      clientCss: of("clientCss"),
      server: of("server"),
      packed: of("packed"),
      clientChunks: of("clientChunks"),
      dependencies: of("dependencies"),
    };
  }

  protected phases(
    period: ReportsPeriod,
    inPeriod: BuildReport[],
    comparable: BuildReport[],
  ): ReportsBuildPhase[] {
    const machines = this.periods.groups(inPeriod, (row) => row.machine ?? "");
    machines.sort((a, b) => a.key.localeCompare(b.key));
    return REPORTS_BUILD_PHASES.flatMap((phase) => {
      const of = (row: BuildReport) => this.phase(row, phase);
      const lines = machines
        .map(({ key, rows }) => ({
          ...(key ? { machine: key } : {}),
          points: this.periods.series(period, rows, this.at, this.newest(of)),
        }))
        .filter((line) => line.points.some((it) => it.value !== undefined));
      return lines.length
        ? [{ phase, duration: this.figure(period, comparable, of), lines }]
        : [];
    }).sort((a, b) => this.length(b) - this.length(a));
  }

  /**
   * What a phase is ordered by: its latest duration, or its longest when the
   * latest machine did not run it.
   */
  protected length(phase: ReportsBuildPhase): number {
    return (
      phase.duration.value ??
      Math.max(
        ...phase.lines.flatMap((line) =>
          line.points.map((it) => it.value ?? 0),
        ),
      )
    );
  }

  protected phase(row: BuildReport, phase: string): number | undefined {
    const steps = row.steps.filter((step) => step.phase === phase);
    return steps.length
      ? this.toMinutes(steps.reduce((total, it) => total + it.durationMs, 0))
      : undefined;
  }

  protected packed(row: BuildReport): number | undefined {
    const sizes = row.apps.flatMap((app) =>
      app.build === undefined && app.packed !== undefined ? [app.packed] : [],
    );
    return sizes.length
      ? sizes.reduce((total, size) => total + size, 0)
      : undefined;
  }

  protected mainBuild(
    row: BuildReport,
    name: string,
  ): BuildReportApp | undefined {
    return row.apps.find((app) => app.app === name && app.build === undefined);
  }

  protected isSized(app: BuildReportApp): boolean {
    return (
      app.build === undefined &&
      [app.clientJs, app.clientCss, app.server, app.packed].some(
        (size) => size !== undefined,
      )
    );
  }

  protected figure(
    period: ReportsPeriod,
    rows: BuildReport[],
    of: (row: BuildReport) => number | undefined,
  ): ReportsFigure {
    const { before: _, ...figure } = this.periods.figure(
      period,
      rows,
      this.at,
      this.newest(of),
    );
    return figure;
  }

  /**
   * Rows come newest first, so the first is what its period ended on.
   */
  protected newest(
    of: (row: BuildReport) => number | undefined,
  ): ReportsFold<BuildReport> {
    return (rows) => (rows[0] ? of(rows[0]) : undefined);
  }

  protected minutes(row: BuildReport): number {
    return this.toMinutes(row.durationMs);
  }

  protected toMinutes(ms: number): number {
    return Math.round(ms / 60) / 1000;
  }
}
