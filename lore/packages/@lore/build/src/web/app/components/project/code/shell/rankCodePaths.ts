/**
 * How well a path answers what was typed, 0 when it does not: its name
 * starting with it, then its name holding it, then its folders, then its
 * letters in order, scattered in the name or in the whole path. The shorter
 * wins between equals.
 */
export const scoreCodePath = (path: string, query: string): number => {
  const text = path.toLowerCase();
  const name = text.slice(text.lastIndexOf("/") + 1);
  if (name.startsWith(query)) return 5 - name.length / 1000;
  if (name.includes(query)) return 4 - name.length / 1000;
  if (text.includes(query)) return 3 - text.length / 10_000;
  if (scattered(name, query)) return 2 - name.length / 1000;
  if (scattered(text, query)) return 1 - text.length / 10_000;
  return 0;
};

/**
 * The `limit` paths that answer `query` best, spaces ignored.
 */
export const rankCodePaths = (
  paths: string[],
  query: string,
  limit: number,
): string[] => {
  const typed = query.toLowerCase().replaceAll(/\s+/g, "");
  if (!typed) return [];
  return paths
    .map((path) => ({ path, score: scoreCodePath(path, typed) }))
    .filter((it) => it.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((it) => it.path);
};

const scattered = (text: string, query: string): boolean => {
  let at = 0;
  for (const letter of text) {
    if (letter === query[at]) at += 1;
  }
  return at === query.length;
};
