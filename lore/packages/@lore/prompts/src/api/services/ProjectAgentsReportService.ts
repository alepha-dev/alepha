import {
  ReportsPages,
  type ReportsPeriod,
  ReportsPeriods,
} from "@lore/core/api";
import {
  type HostJob,
  hostJobs,
  machines,
  type ReportsAgents,
  type ReportsJobResult,
  type ReportsPoint,
  type ReportsQuery,
} from "@lore/core/schemas";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";

/**
 * The Agents tab's report (#Q5977), over the project's agent jobs. A CI job is
 * a host job too, and none of this is about CI.
 */
export class ProjectAgentsReportService {
  protected readonly jobs = $repository(hostJobs);
  protected readonly machines = $repository(machines);
  protected readonly pages = $inject(ReportsPages);
  protected readonly periods = $inject(ReportsPeriods);

  protected readonly queuedAt = (row: ReportJob): string => row.queuedAt;

  protected readonly tokens = (rows: ReportJob[]): number =>
    rows.reduce((sum, row) => sum + row.tokens, 0);

  /**
   * How many rows a ranking and the list carry.
   */
  protected readonly top = 50;

  async report(projectId: number, query: ReportsQuery): Promise<ReportsAgents> {
    const [first] = await this.jobs.findMany({
      where: { projectId: { eq: projectId }, kind: { eq: "agent" } },
      columns: ["queuedAt"],
      orderBy: { column: "queuedAt", direction: "asc" },
      limit: 1,
    });
    const period = this.periods.resolve(query, first?.queuedAt);
    const all = await this.read(projectId, period);
    const rows = all.filter(
      (row) =>
        (query.prompt === undefined || row.prompt === query.prompt) &&
        (query.machine === undefined || row.machine === query.machine) &&
        (query.startedBy === undefined || row.startedBy === query.startedBy) &&
        (query.result === undefined || row.result === query.result),
    );
    const now = rows.filter((row) => this.periods.isNow(period, row.queuedAt));

    // A project whose first job is inside the period has no quiet days before
    // it: its lines start with it rather than with a flat stretch.
    const since =
      first && this.periods.isNow(period, first.queuedAt)
        ? first.queuedAt.slice(0, 10)
        : undefined;
    const trim = (points: ReportsPoint[]) =>
      since
        ? points.filter(
            (_, index) => (points[index + 1]?.date ?? "9999") > since,
          )
        : points;
    const figure = (fold?: (list: ReportJob[]) => number | undefined) => {
      const it = this.periods.figure(period, rows, this.queuedAt, fold);
      return { ...it, series: trim(it.series ?? []) };
    };
    const lineOf = (result: ReportsJobResult) =>
      trim(
        this.periods.series(
          period,
          rows.filter((row) => row.result === result),
          this.queuedAt,
        ),
      );
    const minutes = now.flatMap((row) => row.minutes ?? []);

    return {
      period: this.periods.resource(period),
      ...(since && period.from.slice(0, 10) < since ? { since } : {}),
      jobs: figure(),
      succeeded: figure((list) => this.rate(list)),
      failed: now.filter((row) => row.result === "failed").length,
      cancelled: now.filter((row) => row.result === "cancelled").length,
      runTime: figure((list) =>
        this.periods.median(list.flatMap((row) => row.minutes ?? [])),
      ),
      runMinutes: minutes.reduce((sum, value) => sum + value, 0),
      tokens: figure(this.tokens),
      results: {
        succeeded: lineOf("succeeded"),
        failed: lineOf("failed"),
        cancelled: lineOf("cancelled"),
      },
      by: {
        prompt: this.shares(now, (row) => row.prompt),
        machine: this.shares(now, (row) => row.machine),
        startedBy: this.shares(now, (row) => row.startedBy),
      },
      failures: await this.failures(now),
      options: this.options(
        all.filter((row) => this.periods.isNow(period, row.queuedAt)),
      ),
    };
  }

  /**
   * The share of ended jobs that succeeded, or nothing while none ended.
   */
  protected rate(rows: ReportJob[]): number | undefined {
    const ended = rows.filter((row) => row.result !== "running");
    return ended.length
      ? (ended.filter((row) => row.result === "succeeded").length /
          ended.length) *
          100
      : undefined;
  }

  protected shares(
    rows: ReportJob[],
    keyOf: (row: ReportJob) => string,
  ): ReportsAgents["by"]["prompt"] {
    return this.periods
      .groups(rows, keyOf)
      .slice(0, this.top)
      .map((group) => ({
        key: group.key,
        jobs: group.rows.length,
        failed: group.rows.filter((row) => row.result === "failed").length,
        minutes: this.periods.median(
          group.rows.flatMap((row) => row.minutes ?? []),
        ),
        tokens: this.tokens(group.rows),
      }));
  }

  protected options(rows: ReportJob[]): ReportsAgents["options"] {
    const of = (keyOf: (row: ReportJob) => string) =>
      this.periods
        .groups(rows, (row) => keyOf(row) || undefined)
        .slice(0, this.top)
        .map((group) => group.key);
    return {
      prompt: of((row) => row.prompt),
      machine: of((row) => row.machine),
      startedBy: of((row) => row.startedBy),
    };
  }

  /**
   * The last failed jobs with why. The reason is read for these alone: it runs
   * to two thousand characters, and nothing else here needs it.
   */
  protected async failures(
    rows: ReportJob[],
  ): Promise<ReportsAgents["failures"]> {
    const failed = rows
      .filter((row) => row.result === "failed")
      .toSorted((a, b) => b.queuedAt.localeCompare(a.queuedAt))
      .slice(0, this.top);
    if (failed.length === 0) {
      return [];
    }
    const reasons = await this.jobs.findMany({
      where: { id: { inArray: failed.map((row) => row.id) } },
      columns: ["id", "reason"],
    });
    const reasonOf = new Map(reasons.map((row) => [row.id, row.reason]));
    return failed.map((row) => {
      const reason = reasonOf.get(row.id)?.split("\n")[0]?.trim().slice(0, 200);
      return {
        id: row.id,
        prompt: row.prompt,
        ...(reason ? { reason } : {}),
        ...(row.machine ? { machine: row.machine } : {}),
        at: row.queuedAt,
      };
    });
  }

  protected async read(
    projectId: number,
    period: ReportsPeriod,
  ): Promise<ReportJob[]> {
    const rows = await this.pages.allByUuid((after) =>
      this.jobs.findMany({
        where: {
          projectId: { eq: projectId },
          kind: { eq: "agent" },
          queuedAt: { gte: this.periods.since(period), lte: period.to },
          ...after,
        },
        columns: [
          "id",
          "status",
          "prompt",
          "subjectType",
          "machineId",
          "cause",
          "queuedAt",
          "startedAt",
          "endedAt",
          "outputTokens",
        ],
        orderBy: { column: "id", direction: "asc" },
        limit: this.pages.size,
      }),
    );
    const machineIds = [...new Set(rows.flatMap((row) => row.machineId ?? []))];
    const known = machineIds.length
      ? await this.machines.findMany({
          where: { id: { inArray: machineIds } },
          columns: ["id", "slug"],
        })
      : [];
    const slugOf = new Map(known.map((row) => [row.id, row.slug]));
    return rows.map((row) => ({
      id: row.id,
      queuedAt: row.queuedAt,
      prompt: this.promptOf(row),
      machine: (row.machineId && slugOf.get(row.machineId)) || "",
      startedBy: this.starterOf(row.cause),
      result: this.resultOf(row.status),
      tokens: row.outputTokens ?? 0,
      ...(row.startedAt && row.endedAt
        ? { minutes: this.periods.minutes(row.startedAt, row.endedAt) }
        : {}),
    }));
  }

  /**
   * The prompt a job ran, under the name it has now (#Q5776), or what it was
   * about when it ran none: `chat`.
   */
  protected promptOf(row: Pick<HostJob, "prompt" | "subjectType">): string {
    return row.prompt === "land-pull-requests"
      ? "land"
      : (row.prompt ?? row.subjectType ?? "chat");
  }

  /**
   * Who asked for it, in the words of the filter: a run continuing another was
   * asked for by that job, and one with no cause by a conversation.
   */
  protected starterOf(cause: HostJob["cause"]): string {
    if (!cause) {
      return "chat";
    }
    switch (cause.kind) {
      case "hand":
        return "member";
      case "continuation":
      case "chain":
        return "job";
      default:
        return cause.kind;
    }
  }

  protected resultOf(status: HostJob["status"]): ReportsJobResult {
    switch (status) {
      case "succeeded":
      case "cancelled":
        return status;
      case "failed":
      case "timed_out":
        return "failed";
      default:
        return "running";
    }
  }
}

interface ReportJob {
  id: string;
  queuedAt: string;
  prompt: string;
  machine: string;
  startedBy: string;
  result: ReportsJobResult;
  tokens: number;
  minutes?: number;
}
