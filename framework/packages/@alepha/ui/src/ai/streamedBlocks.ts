/**
 * Where a markdown text holds blocks that are shown in one piece, as `[start,
 * end]` offsets: the code fences and the tables that are complete. One still
 * being written is not in it, since its end is not known: its lines show as
 * they come.
 */
export const streamedBlocks = (
  text: string,
  streaming: boolean,
): Array<[start: number, end: number]> => {
  const blocks: Array<[number, number]> = [];
  let fence: { mark: string; start: number } | undefined;
  let table: { start: number; end: number; lines: number } | undefined;
  const closeTable = () => {
    if (table && table.lines > 1) blocks.push([table.start, table.end]);
    table = undefined;
  };

  let at = 0;
  for (const line of text.split("\n")) {
    const start = at;
    const end = start + line.length;
    at = end + 1;
    const mark = /^\s*(```|~~~)/.exec(line)?.[1];
    if (fence) {
      if (mark === fence.mark) {
        blocks.push([fence.start, end]);
        fence = undefined;
      }
      continue;
    }
    if (mark) {
      closeTable();
      fence = { mark, start };
    } else if (/^\s*\|/.test(line)) {
      table = {
        start: table?.start ?? start,
        end,
        lines: (table?.lines ?? 0) + 1,
      };
    } else {
      closeTable();
    }
  }
  // Nothing after it yet: another row may still come.
  if (!streaming) closeTable();
  return blocks;
};
