/**
 * The one replacement that turns `from` into `to`, without the text they
 * share at both ends.
 *
 * Replacing the whole document moves the caret to its start and loses the
 * folds and the scroll position; CodeMirror maps them through a change that
 * touches only what differs.
 */
export const minimalChange = (
  from: string,
  to: string,
): { from: number; to: number; insert: string } => {
  const shortest = Math.min(from.length, to.length);
  let start = 0;
  while (start < shortest && from[start] === to[start]) start += 1;
  let end = 0;
  while (
    end < shortest - start &&
    from[from.length - 1 - end] === to[to.length - 1 - end]
  ) {
    end += 1;
  }
  return {
    from: start,
    to: from.length - end,
    insert: to.slice(start, to.length - end),
  };
};
