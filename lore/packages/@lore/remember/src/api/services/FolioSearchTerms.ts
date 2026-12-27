/**
 * Turns a caller's free-text query into the `LIKE` conditions every folio
 * search runs (#Q4271).
 *
 * A `LIKE` pattern stays within 50 bytes, the limit D1 enforced ("LIKE or
 * GLOB pattern too complex") and kept since: a query pasted by an agent is
 * often a paragraph, and no word a search needs is longer. So the query
 * is split into words, each word matched on its own and the matches ANDed,
 * at most `MAX_TERMS` words, each cut to fit the pattern limit once escaped
 * and wrapped in `%`. The ORM's `contains` and `containsSensitive` operators
 * match the word literally, so a wildcard in the query matches itself.
 */
export class FolioSearchTerms {
  /**
   * The cap on a `LIKE` pattern, in bytes: D1's limit, kept since.
   */
  static readonly MAX_PATTERN_BYTES = 50;

  /**
   * The words kept from a query: enough for any real search, few enough that
   * a pasted paragraph stays a cheap query.
   */
  static readonly MAX_TERMS = 8;

  protected readonly encoder = new TextEncoder();

  /**
   * The lowercased, deduplicated words of `query`, each short enough that
   * `%<escaped word>%` fits `MAX_PATTERN_BYTES`. Empty for a blank query.
   */
  terms(query: string): string[] {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const terms: string[] = [];
    for (const word of words) {
      const term = this.fit(word);
      if (term && !terms.includes(term)) terms.push(term);
      if (terms.length >= FolioSearchTerms.MAX_TERMS) break;
    }
    return terms;
  }

  /**
   * The where-conditions matching every term of `query` on `searchText`, for
   * the `and` of a folio's or a table row's search. Empty for a blank query.
   *
   * Case-sensitive (#Q6402): `searchText` is written lowercase, as the terms
   * are, and folding the whole text of every folio again, once per word, was
   * most of the time of a search on Postgres.
   */
  textConditions(
    query: string,
  ): Array<{ searchText: { containsSensitive: string } }> {
    return this.terms(query).map((term) => ({
      searchText: { containsSensitive: term },
    }));
  }

  /**
   * The where-conditions matching every term of `query` on `column` whatever
   * its case, to spread into an `and`. Empty for a blank query. For a column
   * kept as it was typed, such as a name.
   */
  conditions<K extends string>(
    column: K,
    query: string,
  ): Array<Record<K, { contains: string }>> {
    return this.terms(query).map(
      (term) =>
        ({ [column]: { contains: term } }) as Record<K, { contains: string }>,
    );
  }

  /**
   * The bytes `term` takes in the pattern, `%` on each side and each `%`, `_`
   * and `\` escaped by a backslash.
   */
  patternBytes(term: string): number {
    const escaped = term.replace(/[\\%_]/g, "\\$&");
    return this.encoder.encode(escaped).length + 2;
  }

  /**
   * Cuts `word` by whole code points until its pattern fits.
   */
  protected fit(word: string): string {
    const chars = Array.from(word);
    while (
      chars.length > 0 &&
      this.patternBytes(chars.join("")) > FolioSearchTerms.MAX_PATTERN_BYTES
    ) {
      chars.pop();
    }
    return chars.join("");
  }
}
