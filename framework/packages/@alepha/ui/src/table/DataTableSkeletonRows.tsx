import type { CSSProperties } from "react";

import { Skeleton } from "../core/Skeleton.tsx";
import { TableCell, TableRow } from "../core/Table.tsx";

export interface DataTableSkeletonRowsProps {
  rows: number;
  cols: number;
  /**
   * The table's `cellPadding` classes, so a placeholder row is as tall as
   * the row it stands in for.
   */
  cellClassName?: string;
  /**
   * Row height floor style matching `DataTableBody`'s data rows.
   */
  rowStyle?: CSSProperties;
}

/**
 * Placeholder rows, shown while the first page loads.
 */
export const DataTableSkeletonRows = (props: DataTableSkeletonRowsProps) => {
  return (
    <>
      {Array.from({ length: props.rows }).map((_, i) => (
        <TableRow key={i} style={props.rowStyle}>
          {Array.from({ length: props.cols }).map((_, j) => (
            <TableCell key={j} className={props.cellClassName}>
              <Skeleton className="h-4 w-full" />
            </TableCell>
          ))}
        </TableRow>
      ))}
    </>
  );
};
