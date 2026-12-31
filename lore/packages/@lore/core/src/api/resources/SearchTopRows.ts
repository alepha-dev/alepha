import type { Infer, ZObject } from "alepha";
import { type PgQueryWhere, type Repository, sql } from "alepha/orm";

/**
 * The rows one kind's search matched, at most `limit` in EACH project, in one
 * statement whatever the number of projects (#Q6708).
 *
 * A plain `LIMIT` caps the whole answer, so the first project with many
 * matches would take every place. The database numbers the matches of each
 * project instead, and keeps the first ones.
 *
 * Those are the best ones, on the same scale as `orderSearchHits`: the number
 * typed, then an exact title, a leading one, one that holds the query, then
 * the rest, each by id, so the same query always answers the same rows.
 */
export class SearchTopRows {
  public async find<T extends ZObject>(
    repository: Repository<T>,
    query: SearchTopRowsQuery<T>,
  ): Promise<Infer<T>[]> {
    // `inArray: []` throws rather than matching nothing.
    if (query.projectIds.length === 0) return [];
    const table = repository.table as Record<string, any>;
    const title = sql`lower(${table[query.title]})`;
    const matches = repository.whereSql(
      repository.readWhere({
        and: [{ projectId: { inArray: [...query.projectIds] } }, query.where],
      }) as PgQueryWhere<T>,
    );
    const byNumber =
      query.number === undefined
        ? sql``
        : sql`WHEN ${table[query.numberColumn]} = ${query.number} THEN 0`;
    const best = sql`${table.id} IN (
      SELECT id FROM (
        SELECT ${table.id} AS id, row_number() OVER (
          PARTITION BY ${table.projectId}
          ORDER BY CASE ${byNumber}
            WHEN ${title} = ${query.needle} THEN 1
            WHEN substr(${title}, 1, ${Array.from(query.needle).length}) = ${query.needle} THEN 2
            WHEN replace(${title}, ${query.needle}, '') <> ${title} THEN 3
            ELSE 4 END, ${table.id}
        ) AS position
        FROM ${table} WHERE ${matches}
      ) ranked WHERE position <= ${query.limit}
    )`;
    return (await repository.findMany({
      where: best as never,
      orderBy: { column: "id", direction: "asc" } as never,
    })) as Infer<T>[];
  }
}

export interface SearchTopRowsQuery<T extends ZObject> {
  projectIds: readonly number[];
  /**
   * What matches, the projects left out.
   */
  where: PgQueryWhere<T>;
  /**
   * The column a hit is titled by.
   */
  title: keyof Infer<T> & string;
  /**
   * The column holding the per-project number.
   */
  numberColumn: keyof Infer<T> & string;
  number?: number;
  /**
   * The query, lowercased.
   */
  needle: string;
  /**
   * Rows per project.
   */
  limit: number;
}
