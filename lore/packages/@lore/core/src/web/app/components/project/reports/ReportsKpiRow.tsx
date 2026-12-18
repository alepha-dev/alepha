import { ReportsKpiCell, type ReportsKpiCellProps } from "./ReportsKpiCell.tsx";
import type { ReportsKpiDeltaProps } from "./ReportsKpiDelta.tsx";

export { ReportsKpiCell, type ReportsKpiCellProps };

export interface ReportsKpi {
  label: string;
  value: string | number;
  /**
   * What the figure counts, behind an info mark.
   */
  definition: string;
  /**
   * Optional secondary line, e.g. "+3 vs last week".
   */
  hint?: string;
  /**
   * The tab that explains this figure.
   */
  href?: string;
  delta?: ReportsKpiDeltaProps["delta"];
}

export interface ReportsKpiRowProps {
  kpis: ReportsKpi[];
}

/**
 * Flat KPI number-row — big figures, no cards.
 */
const ReportsKpiRow = (props: ReportsKpiRowProps) => (
  <div className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
    {props.kpis.map((kpi) => (
      <ReportsKpiCell key={kpi.label} kpi={kpi} />
    ))}
  </div>
);

export default ReportsKpiRow;
