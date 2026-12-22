/**
 * Where the text of a cell starts in a table row's source, counting cells
 * from 0. An escaped `\|` is text, never a border.
 */
export const tableCellOffset = (row: string, cell: number): number => {
  const indent = row.length - row.trimStart().length;
  let at = row[indent] === "|" ? indent + 1 : indent;
  for (let left = cell; left > 0; left--) {
    const rest = /^(?:\\.|[^\\|])*\|/.exec(row.slice(at));
    if (!rest) break;
    at += rest[0].length;
  }
  const text = /^ */.exec(row.slice(at))![0].length;
  return at + text;
};
