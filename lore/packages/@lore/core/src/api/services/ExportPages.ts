/**
 * Rows of a project export read a page at a time, as the archive reaches
 * them (#E198).
 *
 * The archive writes its files in order and one at a time, so only the page
 * holding the file being written is kept: asking for a key of the next page
 * reads that page and lets the previous one go. A project's export holds one
 * page of rows, never all of them, which keeps container memory bounded even
 * on large projects.
 *
 * Keys come in archive order; a page is at most `size` keys, kept under the
 * driver's bound-parameter ceiling by the caller.
 */
export class ExportPages<K, V> {
  protected readonly pageOf = new Map<K, number>();
  protected current = -1;
  protected rows = new Map<K, V>();
  protected loading?: Promise<void>;
  protected readonly keys: readonly K[];
  protected readonly size: number;
  protected readonly load: (batch: K[]) => Promise<Map<K, V>>;

  constructor(
    keys: readonly K[],
    size: number,
    load: (batch: K[]) => Promise<Map<K, V>>,
  ) {
    this.keys = keys;
    this.size = size;
    this.load = load;
    keys.forEach((key, index) => {
      this.pageOf.set(key, Math.floor(index / size));
    });
  }

  /**
   * The row of `key`, reading its page when it is not the one held.
   */
  public async get(key: K): Promise<V | undefined> {
    const page = this.pageOf.get(key);
    if (page === undefined) return undefined;
    while (this.current !== page) {
      if (this.loading) {
        await this.loading;
        continue;
      }
      this.loading = this.read(page).finally(() => {
        this.loading = undefined;
      });
      await this.loading;
    }
    return this.rows.get(key);
  }

  protected async read(page: number): Promise<void> {
    this.rows = new Map();
    const batch = this.keys.slice(page * this.size, (page + 1) * this.size);
    this.rows = await this.load([...batch]);
    this.current = page;
  }
}
