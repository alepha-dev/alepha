import type { ReactNode } from "react";

import MatrixCellDot from "./MatrixCellDot.tsx";
import type { MatrixCell } from "./matrixCells.ts";

export interface MatrixRowCellsProps {
  /**
   * The row's cells, one per column, in the columns' order.
   */
  states: MatrixCell[];
  labels: Record<MatrixCell, string>;
}

/**
 * One row of the traceability matrix, its row header aside. A matrix is
 * nearly all empty (99% of 74,000 cells on a real project), and drawing
 * every empty cell froze the page (#Q6529): a run of them is one table cell
 * spanning it.
 */
const MatrixRowCells = (props: MatrixRowCellsProps) => {
  const cells: ReactNode[] = [];
  let index = 0;
  while (index < props.states.length) {
    const start = index;
    const state = props.states[index];
    if (state === "none") {
      while (props.states[index] === "none") index++;
      cells.push(<td key={start} colSpan={index - start} />);
      continue;
    }
    cells.push(
      <td key={start} className="p-2 text-center">
        <MatrixCellDot state={state} label={props.labels[state]} />
      </td>,
    );
    index++;
  }
  return cells;
};

export default MatrixRowCells;
