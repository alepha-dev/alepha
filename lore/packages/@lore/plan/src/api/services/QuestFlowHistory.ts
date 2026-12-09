import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";

import type { Quest } from "../entities/quests.ts";

export type QuestFlowState =
  | "draft"
  | "todo"
  | "inProgress"
  | "onHold"
  | "done";

export type QuestFlowRow = Pick<
  Quest,
  "createdAt" | "acceptedAt" | "completedAt" | "heldAt" | "shelvedAt"
> &
  Partial<Pick<Quest, "draftAt" | "readyAt">> & {
    history?: Pick<
      Quest["history"][number],
      "at" | "action" | "column" | "started"
    >[];
  };

/**
 * A quest's state on any past day, rebuilt from its timestamps and `history`
 * (#Q2998). The arithmetic only: `QuestFlowService` reads the rows.
 *
 * There is no status column, so "what was this quest on the 3rd" is the same
 * derivation as `QuestResourceMapper.questStatus`, asked of a point in time.
 *
 * Known gaps, inherent to the data, which is why `quest_flow_daily` exists:
 *
 * - **A reopened quest lost its first completion.** `completedAt` holds the
 *   last one, so it reads as open between the two. Quest reopen was deleted in
 *   #E48, so only rows older than that can do this.
 * - **A soft-deleted quest is gone**, from every past day it existed on.
 * - **A hold or shelve before `history` recorded them** has no opening event;
 *   the current `heldAt` / `shelvedAt` still counts.
 * - **Epic and release moves** only exist as display strings in
 *   `history.changes`, so membership on a past day is not rebuilt here.
 * - **Priority, area and tags on a past day are today's**: a filter reads the
 *   quest as it is now.
 * - **A quest drafted twice lost its first release** (#Q4377). `readyAt`
 *   holds the last one, so a quest released, drafted again and released
 *   again reads as a draft from its creation to its last release, and its
 *   lead time starts there. While it is a draft the second time, `draftAt`
 *   says since when, and its first draft still ends at `readyAt`.
 * - **When a released quest became a draft is not stored**: it reads as a
 *   draft from its creation to `readyAt`, which is exact for a quest born
 *   draft or backfilled under a draft epic (`draftAt = createdAt`), and too
 *   early for a to-do quest drafted later.
 */
export class QuestFlowHistory {
  protected readonly dt = $inject(DateTimeProvider);

  /**
   * The last instant of a UTC day: what a state "on" that day means.
   */
  endOf(day: string): number {
    return Date.parse(day) + 86_399_999;
  }

  /**
   * The quest's state at `at`, or nothing when it was not on the board: not
   * created yet, or shelved, which leaves every count.
   *
   * The precedence of `QuestResourceMapper.questStatus`: done, shelved, on
   * hold, in progress, then draft, then to do. A draft is a quest whose
   * `draftAt` was set by then, or whose `readyAt`, the end of its draft, was
   * still to come.
   */
  stateAt(quest: QuestFlowRow, at: number): QuestFlowState | undefined {
    if (this.dt.of(quest.createdAt).valueOf() > at) {
      return undefined;
    }
    if (quest.completedAt && this.dt.of(quest.completedAt).valueOf() <= at) {
      return "done";
    }
    if (this.within(quest, "shelved", "unshelved", quest.shelvedAt, at)) {
      return undefined;
    }
    if (this.within(quest, "held", "unheld", quest.heldAt, at)) {
      return "onHold";
    }
    // An `assigned` row that started nothing (`started: false`, an assign
    // of a quest not in progress, #E196) opens no interval; `stopped` (a
    // start cleared, the assignee kept) closes one, as `unassigned` does.
    if (
      this.within(
        quest,
        "assigned",
        ["unassigned", "stopped"],
        quest.acceptedAt,
        at,
      )
    ) {
      return "inProgress";
    }
    if (
      (quest.draftAt && this.dt.of(quest.draftAt).valueOf() <= at) ||
      (quest.readyAt && this.dt.of(quest.readyAt).valueOf() > at)
    ) {
      return "draft";
    }
    return "todo";
  }

  /**
   * Milliseconds spent per board column, from `moved` events: each column runs
   * until the next move, the last one until `until`.
   */
  columnTimes(
    history: NonNullable<QuestFlowRow["history"]>,
    until: number,
  ): Map<string, number> {
    const moves = history
      .filter((it) => it.action === "moved" && it.column)
      .map((it) => ({
        column: it.column as string,
        at: this.dt.of(it.at).valueOf(),
      }))
      .sort((a, b) => a.at - b.at);
    const times = new Map<string, number>();
    moves.forEach((move, index) => {
      const end = moves[index + 1]?.at ?? until;
      times.set(
        move.column,
        (times.get(move.column) ?? 0) + Math.max(end - move.at, 0),
      );
    });
    return times;
  }

  /**
   * Whether `at` falls in one of the intervals `open` and `close` events draw,
   * or after `current`, the column naming the interval in force.
   */
  protected within(
    quest: QuestFlowRow,
    open: string,
    close: string | string[],
    current: string | undefined,
    at: number,
  ): boolean {
    if (current && this.dt.of(current).valueOf() <= at) {
      return true;
    }
    const closes = Array.isArray(close) ? close : [close];
    let inside = false;
    const events = (quest.history ?? [])
      .filter(
        (it) =>
          (it.action === open && it.started !== false) ||
          closes.includes(it.action),
      )
      .map((it) => ({ action: it.action, at: this.dt.of(it.at).valueOf() }))
      .sort((a, b) => a.at - b.at);
    for (const event of events) {
      if (event.at > at) {
        break;
      }
      inside = event.action === open;
    }
    return inside;
  }
}
