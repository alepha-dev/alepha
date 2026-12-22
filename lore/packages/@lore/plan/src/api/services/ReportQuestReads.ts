import { ReportsPages } from "@lore/core/api";
import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $repository, type PgQueryWhere } from "alepha/orm";

import { questHistoryEvents } from "../entities/questHistoryEvents.ts";
import { quests } from "../entities/quests.ts";
import { QuestHoldTime } from "./QuestHoldTime.ts";

/**
 * The quests the Reports tabs read, once for all of them (#Q5974), so two tabs
 * cannot time the same quest differently.
 *
 * Every read is paged by primary key: a project completes more quests in a
 * month than one statement may return (`db.unbounded-read`, #Q5489).
 */
export class ReportQuestReads {
  protected readonly quests = $repository(quests);
  protected readonly pages = $inject(ReportsPages);
  protected readonly holdTime = $inject(QuestHoldTime);
  protected readonly dt = $inject(DateTimeProvider);

  /**
   * The quests of `scope` completed between `since` and `until`, with their
   * times in minutes.
   *
   * `cycle` is accepted to done with hold time taken out, and absent for a
   * quest completed without ever being accepted. `lead` starts when the quest
   * was ready (#Q4377): a draft waits on nobody. Hold time stays in it, since
   * whoever asked for the quest waited through it.
   */
  async completed(
    scope: PgQueryWhere<typeof quests.schema>,
    since: string | undefined,
    until: string,
  ): Promise<ReportCompletedQuest[]> {
    const where = {
      ...scope,
      completedAt: {
        isNotNull: true as const,
        ...(since ? { gte: since } : {}),
        lte: until,
      },
    };
    const [rows, held] = await Promise.all([
      this.pages.all((after) =>
        this.quests.findMany({
          where: { ...where, ...after },
          columns: [
            "id",
            "shortId",
            "title",
            "area",
            "priority",
            "size",
            "tags",
            "releaseId",
            "epicId",
            "feedbackId",
            "createdAt",
            "readyAt",
            "acceptedAt",
            "completedAt",
          ],
          orderBy: { column: "id", direction: "asc" },
          limit: this.pages.size,
        }),
      ),
      // `history` is heavy, and only a quest once held needs it.
      this.pages.all((after) =>
        this.quests.findMany({
          where: { and: [{ ...where, ...after }, questHistoryEvents.held] },
          columns: ["id", "history"],
          orderBy: { column: "id", direction: "asc" },
          limit: this.pages.size,
        }),
      ),
    ]);
    const historyOf = new Map(held.map((row) => [row.id, row.history]));

    return rows.map((row) => {
      const done = this.dt.of(row.completedAt!).valueOf();
      // `readyAt` holds the last release only: a quest drafted twice waits
      // from the second (`QuestFlowHistory`'s known gaps).
      const ready = this.dt.of(row.readyAt ?? row.createdAt).valueOf();
      const accepted = row.acceptedAt
        ? this.dt.of(row.acceptedAt).valueOf()
        : undefined;
      return {
        ...row,
        completedAt: row.completedAt!,
        cycle:
          accepted === undefined
            ? undefined
            : Math.max(
                done -
                  accepted -
                  this.holdTime.within(
                    historyOf.get(row.id) ?? [],
                    accepted,
                    done,
                  ),
                0,
              ) / 60_000,
        lead: Math.max(done - ready, 0) / 60_000,
      };
    });
  }

  /**
   * The quests of `scope` not completed, whatever they wait on.
   */
  open(scope: PgQueryWhere<typeof quests.schema>) {
    return this.pages.all((after) =>
      this.quests.findMany({
        where: { ...scope, completedAt: { isNull: true }, ...after },
        columns: [
          "id",
          "shortId",
          "title",
          "priority",
          "size",
          "dependsOn",
          "epicId",
          "createdAt",
          "acceptedAt",
          "heldAt",
          "reviewAt",
          "landingAt",
        ],
        orderBy: { column: "id", direction: "asc" },
        limit: this.pages.size,
      }),
    );
  }
}

export interface ReportCompletedQuest {
  id: number;
  shortId: number;
  title: string;
  area: string;
  priority: string;
  size: number;
  tags: string[];
  releaseId?: number;
  epicId?: number;
  feedbackId?: number;
  createdAt: string;
  acceptedAt?: string;
  completedAt: string;
  /**
   * Minutes from accepted to done.
   */
  cycle?: number;
  /**
   * Minutes from created, or ready, to done.
   */
  lead: number;
}
