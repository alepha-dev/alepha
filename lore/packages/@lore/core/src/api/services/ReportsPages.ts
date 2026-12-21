/**
 * Every row of a read, asked for in pages by primary key (#E255): a report
 * covers more rows than one statement may return (`db.unbounded-read`,
 * #Q5489).
 */
export class ReportsPages {
  /**
   * What `limit` of the paged read has to be.
   */
  readonly size = 1000;

  /**
   * `read` spreads `after` into its `where`, orders by `id` ascending and
   * limits to {@link size}.
   */
  all<T extends { id: number }>(
    read: (after: { id?: { gt: number } }) => Promise<T[]>,
  ): Promise<T[]> {
    return this.follow(read);
  }

  /**
   * {@link all}, for an entity whose key is a uuid.
   */
  allByUuid<T extends { id: string }>(
    read: (after: { id?: { gt: string } }) => Promise<T[]>,
  ): Promise<T[]> {
    return this.follow(read);
  }

  protected async follow<K extends number | string, T extends { id: K }>(
    read: (after: { id?: { gt: K } }) => Promise<T[]>,
  ): Promise<T[]> {
    const rows: T[] = [];
    let after: { id?: { gt: K } } = {};
    for (;;) {
      const page = await read(after);
      rows.push(...page);
      if (page.length < this.size) {
        return rows;
      }
      after = { id: { gt: page[page.length - 1]!.id } };
    }
  }
}
