import { sql } from "alepha/orm";

/**
 * Which quests hold an event in `history`, for the reads that need the past of
 * those few (#Q5953): the predicate of a partial index of `quests`, and the
 * same text in the query it serves.
 *
 * `history` is the heavy column: a pattern on it unpacks the whole text of
 * every quest it is asked of, seconds on a large project. The database answers
 * from the index only when it can prove, while planning, that the query asks
 * for rows the index holds. So the pattern is written in the statement and
 * never bound (`{ history: { like } }` binds it, and a plan Postgres reuses for
 * every value cannot use the index), and both sides read this one constant.
 *
 * `cast` and not `::text`, which SQLite does not have.
 */
export const questHistoryEvents = {
  /**
   * Once on hold: what cycle time takes out.
   */
  held: sql`cast(history as text) like '%"held"%'`,
  /**
   * A past its timestamps do not tell: held, shelved, or a start cleared.
   */
  flow: sql`(cast(history as text) like '%"held"%' or cast(history as text) like '%"shelved"%' or cast(history as text) like '%"unassigned"%' or cast(history as text) like '%"stopped"%')`,
};
