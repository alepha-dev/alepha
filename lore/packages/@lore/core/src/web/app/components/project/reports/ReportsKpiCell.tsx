import { cn, textLinkUnderlineClassName } from "@alepha/ui";
import { useRouter } from "alepha/react/router";

import ReportsDefinition from "./ReportsDefinition.tsx";
import ReportsKpiDelta from "./ReportsKpiDelta.tsx";
import type { ReportsKpi } from "./ReportsKpiRow.tsx";

export interface ReportsKpiCellProps {
  kpi: ReportsKpi;
}

/**
 * One figure: the number, its label (a link to the tab that explains it),
 * its definition and its change against the previous period.
 */
export const ReportsKpiCell = (props: ReportsKpiCellProps) => {
  const router = useRouter();
  const { kpi } = props;
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-2xl font-bold tabular-nums">{kpi.value}</span>
      <span className="text-muted-foreground flex items-center gap-1 text-xs">
        {kpi.href ? (
          <a
            {...router.anchor(kpi.href as `/${string}`)}
            className={cn(textLinkUnderlineClassName, "hover:text-foreground")}
          >
            {kpi.label}
          </a>
        ) : (
          kpi.label
        )}
        <ReportsDefinition text={kpi.definition} />
      </span>
      {kpi.hint ? (
        <span className="text-muted-foreground/70 text-xs">{kpi.hint}</span>
      ) : null}
      {kpi.delta ? <ReportsKpiDelta delta={kpi.delta} /> : null}
    </div>
  );
};

export default ReportsKpiCell;
