import type { RequirementStatus } from "../../../../api/schemas/requirementStatusSchema.ts";
import { MATRIX_TINT } from "./matrixTint.ts";

export interface MatrixCellButtonProps {
  /**
   * How many of the chapter's requirements the column holds, and the worst
   * status among them.
   */
  count: number;
  status: RequirementStatus;
  /**
   * The None column: a requirement there is a gap, whatever its status.
   */
  none: boolean;
  wide: boolean;
  label: string;
  selected: boolean;
  onClick: () => void;
}

/**
 * One cell of the traceability matrix (#E264): opens its chapter on the
 * requirements it counts.
 */
const MatrixCellButton = (props: MatrixCellButtonProps) => (
  <button
    type="button"
    aria-label={props.label}
    aria-pressed={props.selected}
    data-cell={props.status}
    onClick={props.onClick}
    className={`mx-auto flex h-6 items-center justify-center rounded border text-xs font-medium tabular-nums hover:brightness-125 ${
      props.wide ? "w-8.5" : "w-6.5"
    } ${props.none ? MATRIX_TINT.not_covered : MATRIX_TINT[props.status]} ${
      props.selected
        ? "ring-primary ring-offset-background ring-2 ring-offset-2"
        : ""
    }`}
  >
    {props.count}
  </button>
);

export default MatrixCellButton;
