import { formatReference } from "@lore/core/web";

import type { RequirementRow } from "../../../../api/schemas/requirementRowSchema.ts";
import { formatMetricValue } from "../requirements/metricText.ts";
import RequirementStatusBadge from "../requirements/RequirementStatusBadge.tsx";
import MatrixUseCases from "./MatrixUseCases.tsx";

export interface MatrixRequirementRowProps {
  row: RequirementRow;
  /**
   * The matrix's columns, which the row spans.
   */
  columns: number;
  selected: boolean;
  onSelect: (number: number) => void;
}

/**
 * A requirement under its opened chapter (#E264): what it says, what
 * verifies it and its status. A click shows its impact chain.
 */
const MatrixRequirementRow = (props: MatrixRequirementRowProps) => {
  const { row } = props;
  return (
    <tr
      className={`cursor-pointer border-b ${
        props.selected ? "bg-hover" : "bg-card hover:bg-hover-weak"
      }`}
      data-testid="matrix-row"
      onClick={() => props.onSelect(row.number)}
    >
      <td colSpan={props.columns} className="p-0">
        <div className="flex h-9 items-center gap-3 ps-8 pe-2">
          <button
            type="button"
            className="min-w-0 flex-1 truncate text-start"
            title={row.statement}
            aria-pressed={props.selected}
          >
            <span className="font-semibold">
              {formatReference("requirement", row.number)}
            </span>{" "}
            {row.statement}
          </button>
          {row.metric ? (
            <span
              className="text-muted-foreground shrink-0 text-xs tabular-nums"
              data-testid="matrix-metric"
            >
              {row.metricValue === undefined
                ? "-"
                : formatMetricValue(row.metric, row.metricValue)}
            </span>
          ) : (
            <MatrixUseCases useCases={row.useCases} />
          )}
          <span className="flex w-32 shrink-0 justify-end">
            <RequirementStatusBadge status={row.status} />
          </span>
        </div>
      </td>
    </tr>
  );
};

export default MatrixRequirementRow;
