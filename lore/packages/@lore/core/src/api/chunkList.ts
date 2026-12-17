/**
 * Split a list into fixed-size slices. Empty input yields no slices.
 */
export const chunkList = <T>(items: readonly T[], size = 1_000): T[][] => {
  const batches: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    batches.push(items.slice(i, i + size));
  }
  return batches;
};

/**
 * Page a 1-to-many read by ascending `id` so child amplification past one
 * page never trips `db.unbounded-read` (#Q5441).
 */
export const collectKeysetPages = async <R extends { id: number }>(
  readPage: (limit: number, afterId?: number) => Promise<R[]>,
  pageSize = 1_000,
): Promise<R[]> => {
  const rows: R[] = [];
  let afterId: number | undefined;
  while (true) {
    const page = await readPage(pageSize, afterId);
    rows.push(...page);
    if (page.length < pageSize) break;
    afterId = page.at(-1)!.id;
  }
  return rows;
};
