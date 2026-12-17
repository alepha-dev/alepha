/**
 * Splits a list of ids into bounded batches for `inArray` queries (#Q5328).
 *
 * Every value in an `inArray` is one bound parameter. SQLite allows up to
 * 32,766 and Postgres up to 65,535, so ordinary pages and project lists run in
 * a single statement at {@link BoundParameters.limit}, while genuinely
 * unbounded lists (project exports, bulk deletes, commit ancestry, coverage
 * reads) stay bounded instead of bloating query planning with tens of
 * thousands of placeholders.
 *
 * Also acts as the shared empty-array guard: `{ inArray: [] }` throws from the
 * repository, while {@link BoundParameters.chunk} yields zero batches.
 */
export class BoundParameters {
  /**
   * Values per statement. 1,000 keeps every normal board/page/project read in
   * one query while staying well under SQLite's 32,766 and Postgres's 65,535
   * bound-parameter ceilings.
   */
  readonly limit = 1_000;

  /**
   * Split ids into batches of at most {@link BoundParameters.limit}.
   *
   * An empty input gives no batches at all rather than one empty batch, which
   * is what callers want: `inArray: []` throws.
   */
  chunk<T>(ids: readonly T[]): T[][] {
    const batches: T[][] = [];
    for (let i = 0; i < ids.length; i += this.limit) {
      batches.push(ids.slice(i, i + this.limit));
    }
    return batches;
  }

  /**
   * Run `read` once per batch and concatenate the rows, sequentially.
   */
  async collect<T, R>(
    ids: readonly T[],
    read: (batch: T[]) => Promise<R[]>,
  ): Promise<R[]> {
    const rows: R[] = [];
    for (const batch of this.chunk(ids)) {
      rows.push(...(await read(batch)));
    }
    return rows;
  }

  /**
   * Run a keyset-paged 1-to-many read per batch of parent ids (#Q5441),
   * returning at most {@link limit} rows per query ordered by ascending `id`
   * so child amplification past 1,000 rows never trips `db.unbounded-read`.
   */
  async collectPaged<T, R extends { id: number }>(
    ids: readonly T[],
    readPage: (batch: T[], limit: number, afterId?: number) => Promise<R[]>,
  ): Promise<R[]> {
    const rows: R[] = [];
    for (const batch of this.chunk(ids)) {
      let afterId: number | undefined;
      while (true) {
        const page = await readPage(batch, this.limit, afterId);
        rows.push(...page);
        if (page.length < this.limit) break;
        afterId = page.at(-1)!.id;
      }
    }
    return rows;
  }
}
