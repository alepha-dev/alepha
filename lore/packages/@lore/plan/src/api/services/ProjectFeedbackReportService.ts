import { ReportsPeriods } from "@lore/core/api";
import type { ReportsFeedback, ReportsQuery } from "@lore/core/schemas";
import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $repository } from "alepha/orm";

import { feedback } from "../entities/feedback.ts";
import { quests } from "../entities/quests.ts";
import { FeedbackPageName } from "./FeedbackPageName.ts";
import { ReportQuestReads } from "./ReportQuestReads.ts";

/**
 * The Feedback tab's report (#Q5976): from received to shipped.
 *
 * A feedback's area is its first quest's: nobody files one under an area, and
 * the quest is where the answer to "what is it about" was written.
 */
export class ProjectFeedbackReportService {
  protected readonly feedback = $repository(feedback);
  protected readonly quests = $repository(quests);
  protected readonly reads = $inject(ReportQuestReads);
  protected readonly periods = $inject(ReportsPeriods);
  protected readonly pageName = $inject(FeedbackPageName);
  protected readonly dt = $inject(DateTimeProvider);

  /**
   * How many rows a ranking and the list carry.
   */
  protected readonly top = 50;

  async report(
    projectId: number,
    query: ReportsQuery,
  ): Promise<ReportsFeedback> {
    const all = await this.read(projectId);
    const period = this.periods.resolve(
      query,
      all.map((row) => row.createdAt).toSorted()[0],
    );
    const pageOf = await this.pagesOf(
      projectId,
      this.periods.since(period),
      period.to,
      query.page !== undefined,
    );
    const named = all.map((row) => ({ ...row, page: pageOf.get(row.id) }));
    const rows = named.filter(
      (row) =>
        (query.page === undefined || row.page === query.page) &&
        (query.area === undefined || row.area === query.area),
    );
    const received = rows.filter((row) =>
      this.periods.isNow(period, row.createdAt),
    );

    const receivedAt = (row: ReportFeedback) => row.createdAt;
    const answers = (list: ReportFeedback[]) =>
      list.flatMap((row) =>
        row.triagedAt
          ? [this.periods.minutes(row.createdAt, row.triagedAt)]
          : [],
      );
    const shipping = (list: ReportFeedback[]) =>
      list.flatMap((row) =>
        row.shippedAt
          ? [this.periods.minutes(row.createdAt, row.shippedAt)]
          : [],
      );
    const shares = (
      keyOf: (row: (typeof received)[number]) => string | undefined,
    ) =>
      this.periods
        .groups(received, (row) => keyOf(row) ?? "")
        .slice(0, this.top)
        .map((group) => ({
          key: group.key,
          received: group.rows.length,
          shipped: shipping(group.rows).length,
          minutes: this.periods.median(shipping(group.rows)),
        }));
    const now = this.dt.nowISOString();

    return {
      period: this.periods.resource(period),
      received: this.periods.figure(period, rows, receivedAt),
      answered: this.periods.figure(period, rows, receivedAt, (list) =>
        this.periods.median(answers(list)),
      ),
      waiting: rows.filter((row) => row.status === "pending").length,
      shipping: this.periods.figure(period, rows, receivedAt, (list) =>
        this.periods.median(shipping(list)),
      ),
      shippingP85: this.periods.p85(shipping(received)),
      shipped: this.periods.series(period, rows, (row) => row.shippedAt),
      steps: {
        received: received.length,
        accepted: received.filter((row) => row.status === "accepted").length,
        withQuest: received.filter((row) => row.quests > 0).length,
        shipped: received.filter((row) => row.shippedAt).length,
      },
      by: {
        page: shares((row) => row.page),
        area: shares((row) => row.area),
      },
      open: rows
        .filter(
          (row) =>
            row.status === "pending" ||
            (row.status === "accepted" && !row.shippedAt),
        )
        .toSorted((a, b) => a.createdAt.localeCompare(b.createdAt))
        .slice(0, this.top)
        .map((row) => ({
          shortId: row.shortId,
          title: row.title,
          minutes: this.periods.minutes(row.createdAt, now),
          state:
            row.status === "pending"
              ? ("waiting" as const)
              : row.quests > 0
                ? ("accepted" as const)
                : ("noQuest" as const),
        })),
      pages: this.periods
        .groups(
          named.filter((row) => this.periods.isNow(period, row.createdAt)),
          (row) => row.page || undefined,
        )
        .slice(0, this.top)
        .map((group) => group.key),
    };
  }

  /**
   * Every feedback of the project, with what became of it.
   *
   * Shipped once EVERY quest it became is done: a report fixed by half of its
   * quests is not fixed.
   */
  protected async read(projectId: number): Promise<ReportFeedback[]> {
    const [rows, linked] = await Promise.all([
      this.reads.pages((after) =>
        this.feedback.findMany({
          where: { projectId: { eq: projectId }, ...after },
          columns: [
            "id",
            "shortId",
            "title",
            "createdAt",
            "status",
            "triagedAt",
          ],
          orderBy: { column: "id", direction: "asc" },
          limit: ReportQuestReads.PAGE,
        }),
      ),
      this.reads.pages((after) =>
        this.quests.findMany({
          where: {
            projectId: { eq: projectId },
            feedbackId: { isNotNull: true },
            ...after,
          },
          columns: ["id", "feedbackId", "completedAt", "area"],
          orderBy: { column: "id", direction: "asc" },
          limit: ReportQuestReads.PAGE,
        }),
      ),
    ]);
    const questsOf = new Map(
      this.periods
        .groups(linked, (quest) => quest.feedbackId)
        .map((group) => [group.key, group.rows]),
    );
    return rows.map((row) => {
      const became = questsOf.get(row.id) ?? [];
      const shipped =
        became.length > 0 && became.every((quest) => quest.completedAt);
      return {
        ...row,
        quests: became.length,
        area: became[0]?.area,
        shippedAt: shipped
          ? became
              .map((quest) => quest.completedAt!)
              .toSorted()
              .at(-1)
          : undefined,
      };
    });
  }

  /**
   * The page of each feedback received in the period, or of every one when the
   * report is narrowed to a page. `source` is heavy, and nothing else needs it.
   */
  protected async pagesOf(
    projectId: number,
    since: string,
    until: string,
    every: boolean,
  ): Promise<Map<number, string>> {
    const rows = await this.reads.pages((after) =>
      this.feedback.findMany({
        where: {
          projectId: { eq: projectId },
          ...(every ? {} : { createdAt: { gte: since, lte: until } }),
          ...after,
        },
        columns: ["id", "source"],
        orderBy: { column: "id", direction: "asc" },
        limit: ReportQuestReads.PAGE,
      }),
    );
    return new Map(rows.map((row) => [row.id, this.pageName.of(row.source)]));
  }
}

interface ReportFeedback {
  id: number;
  shortId: number;
  title: string;
  createdAt: string;
  status: "pending" | "accepted" | "rejected";
  triagedAt?: string;
  /**
   * How many quests it became.
   */
  quests: number;
  area?: string;
  shippedAt?: string;
}
