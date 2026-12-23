import { useI18n } from "alepha/react/i18n";

import type { AnalyticsMetric, AnalyticsSeries } from "./analyticsPageTypes.ts";
import { useAnalyticsFormat } from "./useAnalyticsFormat.ts";

export interface AnalyticsPlotTableProps {
  label: string;
  format: AnalyticsMetric["format"];
  buckets: string[];
  series: AnalyticsSeries[];
}

/**
 * The figures of a chart as a table, for assistive technology only.
 */
export const AnalyticsPlotTable = (props: AnalyticsPlotTableProps) => {
  const { tr } = useI18n();
  const format = useAnalyticsFormat();
  return (
    <div className="sr-only">
      <table>
        <caption>{props.label}</caption>
        <thead>
          <tr>
            <th>{tr("admin.analytics.date", { default: "Date" })}</th>
            {props.series.map((it, index) => (
              <th key={`${index}:${it.name}`}>{it.name}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {props.buckets.map((bucket, index) => (
            <tr key={bucket}>
              <th>{format.bucket(bucket, true)}</th>
              {props.series.map((it, at) => {
                const value = it.values[index] ?? null;
                return (
                  <td key={`${at}:${it.name}`}>
                    {value === null
                      ? tr("admin.analytics.noData", { default: "No data" })
                      : format.figure(props.format, value)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};
