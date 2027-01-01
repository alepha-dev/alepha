import { useI18n } from "alepha/react/i18n";
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import type {
  ReportsPeriodResource,
  ReportsPoint,
} from "../../../../../../api/schemas/reportsFigureSchema.ts";
import ReportsBarChart from "./ReportsBarChart.client.tsx";
import type { ReportsColor } from "./reportsColors.ts";
import ReportsEmpty from "./ReportsEmpty.tsx";
import ReportsLineChart from "./ReportsLineChart.client.tsx";
import ReportsTile from "./ReportsTile.tsx";
import type { ReportsTileMetric } from "./ReportsTileAddToDashboard.tsx";
import { useReportsFormat } from "./useReportsFormat.ts";

export interface ReportsSeriesTileProps {
  icon: LucideIcon;
  title: string;
  period: Pick<ReportsPeriodResource, "grain">;
  series: ReportsSeries[];
  /**
   * The previous period's line, of the first series.
   */
  before?: ReportsPoint[];
  /**
   * Bars for what happened in each point, a line for a level that holds
   * between two of them.
   */
  kind?: "bars" | "stacked" | "lines";
  /**
   * Fit the axis to a line's readings. See `ReportsLineChart`.
   */
  zoom?: boolean;
  /**
   * Break a line where a point has no value. See `ReportsLineChart`.
   */
  gaps?: boolean;
  format?: (value: number) => string;
  size?: "wide" | "half" | "full";
  control?: ReactNode;
  /**
   * The dashboard metric showing the same thing, when there is one.
   */
  metric?: ReportsTileMetric;
}

/**
 * What happened over the period, one point per day, week or month (#Q5972):
 * the legend, the chart and the CSV of the same series.
 */
const ReportsSeriesTile = (props: ReportsSeriesTileProps) => {
  const { tr, l } = useI18n();
  const format = useReportsFormat();
  const { series } = props;
  const kind = props.kind ?? "bars";
  const write = props.format ?? ((value: number) => l(value));

  const { before } = props;
  const beforeLabel = tr("reports.legend.before");
  const axis = series[0]?.points ?? [];
  const rows = axis.map((point, index) => ({
    date: point.date,
    ...Object.fromEntries(
      series.map((it) => [it.key, it.points[index]?.value]),
    ),
    ...(before ? { before: before[index]?.value } : {}),
  }));
  const empty = [...series.map((it) => it.points), before ?? []].every(
    (points) => points.every((point) => !point.value),
  );
  const data = rows.map((row) => ({
    ...row,
    x: format.date(row.date, props.period.grain),
  }));

  return (
    <ReportsTile
      icon={props.icon}
      title={props.title}
      size={props.size ?? "half"}
      control={props.control}
      metric={props.metric}
      csv={empty ? [] : rows}
      legend={[
        ...series.map((it) => ({ label: it.label, color: it.color })),
        ...(before
          ? [{ label: beforeLabel, color: "muted" as const, dashed: true }]
          : []),
      ]}
    >
      {empty ? (
        <ReportsEmpty text={tr("reports.empty.period")} />
      ) : kind === "lines" ? (
        <ReportsLineChart
          label={props.title}
          data={data}
          series={series}
          zoom={props.zoom}
          gaps={props.gaps}
          ticks={props.size === "wide" ? 3 : undefined}
          format={write}
        />
      ) : (
        <ReportsBarChart
          label={props.title}
          data={data}
          series={series}
          stacked={kind === "stacked"}
          before={before ? { key: "before", label: beforeLabel } : undefined}
          format={write}
        />
      )}
    </ReportsTile>
  );
};

export interface ReportsSeries {
  key: string;
  label: string;
  color: ReportsColor;
  points: ReportsPoint[];
}

export default ReportsSeriesTile;
