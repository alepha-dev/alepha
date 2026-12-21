import {
  cn,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import type { ReactNode } from "react";

import ReportsEmpty from "./ReportsEmpty.tsx";

export interface ReportsTableProps {
  columns: string[];
  rows: ReportsTableRow[];
  /**
   * Narrow the page to a row, or back when it is `picked` already.
   */
  onPick?: (row: ReportsTableRow) => void;
  picked?: string;
}

/**
 * A few columns of a few rows, filling their tile to its edge (#Q5972). The
 * first column names the row, the others are its numbers.
 */
const ReportsTable = (props: ReportsTableProps) => {
  const { tr } = useI18n();

  if (props.rows.length === 0) {
    return <ReportsEmpty text={tr("reports.empty.period")} />;
  }

  return (
    <div className="mx-px -mb-3.5 min-h-0 flex-1 overflow-auto rounded-b-xl">
      <Table
        containerClassName="overflow-visible"
        className="[&_:is(td,th)]:text-end [&_:is(td,th):first-child]:ps-3.5 [&_:is(td,th):first-child]:text-start [&_:is(td,th):last-child]:pe-3.5"
      >
        <TableHeader className="bg-muted sticky top-0 z-10">
          <TableRow>
            {props.columns.map((column) => (
              <TableHead key={column} className="h-8 text-xs">
                {column}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {props.rows.map((row) => (
            <TableRow
              key={row.key}
              data-testid="report-table-row"
              data-state={props.picked === row.key ? "selected" : undefined}
              className={cn(props.onPick && "cursor-pointer")}
              onClick={props.onPick ? () => props.onPick?.(row) : undefined}
            >
              {row.cells.map((cell, index) => (
                <TableCell
                  key={props.columns[index]}
                  className="py-1.5 text-[12.5px] tabular-nums"
                >
                  {index === 0 && props.onPick ? (
                    // The row's click is the pointer's; the keyboard reaches
                    // the same act through its name.
                    <button
                      type="button"
                      aria-pressed={props.picked === row.key}
                      className="focus-visible:ring-ring/50 rounded font-medium outline-none focus-visible:ring-[3px]"
                      onClick={(event) => {
                        event.stopPropagation();
                        props.onPick?.(row);
                      }}
                    >
                      {cell}
                    </button>
                  ) : index === 0 ? (
                    <span className="font-medium">{cell}</span>
                  ) : (
                    cell
                  )}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
};

export interface ReportsTableRow {
  key: string;
  cells: ReactNode[];
}

export default ReportsTable;
