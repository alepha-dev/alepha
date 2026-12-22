import type { CodeLogEntry } from "../../../../../../api/schemas/codeLogEntrySchema.ts";

/**
 * How far apart, in seconds, two commits of one landing may be: the landing
 * job writes them one after the other.
 */
const LANDING_WINDOW = 30 * 60;

export interface CodeTimelineRow {
  commit: CodeLogEntry;
  /**
   * The sha Verify ran on for this commit: its own, or the one at the top of
   * the landing it belongs to.
   */
  verified?: CodeLogEntry;
  /**
   * Landed with the row above, and with the row below.
   */
  joinedUp: boolean;
  joinedDown: boolean;
}

export interface CodeTimelineDay {
  /**
   * The day, `2026-12-22`, in the zone `dayOf` reads.
   */
  day: string;
  rows: CodeTimelineRow[];
}

/**
 * A history by day, each commit told whether it landed with its neighbours:
 * Verify runs on the last commit of a push, so the ones right under it with
 * no result of their own were checked with it.
 *
 * `joined` is off for a narrowed history, whose neighbours are not the
 * repository's.
 */
export const codeTimeline = (
  commits: CodeLogEntry[],
  dayOf: (seconds: number) => string,
  joined = true,
): CodeTimelineDay[] => {
  const days: CodeTimelineDay[] = [];
  let top: CodeLogEntry | undefined;
  let previous: CodeTimelineRow | undefined;
  for (const commit of commits) {
    const landed =
      joined &&
      !commit.verify &&
      top !== undefined &&
      previous?.verified === top &&
      top.committedAt - commit.committedAt <= LANDING_WINDOW;
    if (commit.verify) top = commit;
    const day = dayOf(commit.committedAt);
    const row: CodeTimelineRow = {
      commit,
      verified: commit.verify ? commit : landed ? top : undefined,
      joinedUp: false,
      joinedDown: false,
    };
    const current = days.at(-1);
    if (current?.day === day) {
      if (landed && previous) {
        row.joinedUp = true;
        previous.joinedDown = true;
      }
      current.rows.push(row);
    } else {
      days.push({ day, rows: [row] });
    }
    previous = row;
  }
  return days;
};
