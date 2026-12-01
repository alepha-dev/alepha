import type { ColumnDef } from "./dataTableTypes.ts";

/**
 * The container widths, in pixels, under which the columns of each
 * `ColumnDef.priority` hide, when the table gives no `priorityWidths`.
 * The larger the number, the wider the table it needs. Priority 1 has
 * none: it never hides.
 */
export const DATA_TABLE_PRIORITY_WIDTHS: Readonly<Record<number, number>> = {
  2: 480,
  3: 640,
  4: 768,
  5: 960,
};

/**
 * The visible columns that fit a table of `width` pixels: every column
 * whose priority has a width above it goes. Nothing goes while the width is
 * unknown, and the first column always stays, so a narrow table never draws
 * no column at all.
 */
export const fitColumnsToWidth = <T>(
  columns: Array<[string, ColumnDef<T>]>,
  width: number | undefined,
  widths: Readonly<Record<number, number>> = DATA_TABLE_PRIORITY_WIDTHS,
): Array<[string, ColumnDef<T>]> => {
  if (width === undefined) return columns;
  const kept = columns.filter(([, def]) => {
    if (def.priority === undefined) return true;
    const under = widths[def.priority];
    return under === undefined || width >= under;
  });
  return kept.length > 0 ? kept : columns.slice(0, 1);
};
