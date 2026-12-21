import { cn } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import type { CSSProperties, ReactNode } from "react";

import ReportsEmpty from "./ReportsEmpty.tsx";
import { type ReportsLink, useReportsAnchor } from "./useReportsAnchor.ts";

export interface ReportsRankingProps {
  /**
   * The headers of the numbers, with a width for a tile holding many.
   */
  columns: Array<{ label: string; width?: string }>;
  rows: ReportsRankingRow[];
  /**
   * Narrow the page to one row, or back when it is `picked` already.
   */
  onPick?: (row: ReportsRankingRow) => void;
  picked?: string;
}

/**
 * What a figure is made of, largest first (#Q5972): the Analytics page's own
 * leaderboard rows. The bar sits behind the label, so a share is a length
 * before it is a number and costs the row no height.
 */
const ReportsRanking = (props: ReportsRankingProps) => {
  const { tr } = useI18n();
  const anchor = useReportsAnchor();

  if (props.rows.length === 0) {
    return <ReportsEmpty text={tr("reports.empty.period")} />;
  }

  const longest = Math.max(...props.rows.map((row) => row.weight), 1);
  const grid: CSSProperties = {
    gridTemplateColumns: `minmax(0,1fr) ${props.columns
      .map((column) => column.width ?? "4.5rem")
      .join(" ")}`,
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-1.5">
      <div
        className="text-muted-foreground bg-card sticky top-0 z-10 grid items-center gap-2 px-2 pb-0.5 text-[0.6875rem] font-medium tracking-wide uppercase"
        style={grid}
      >
        <span />
        {props.columns.map((column) => (
          <span key={column.label} className="text-right">
            {column.label}
          </span>
        ))}
      </div>
      {props.rows.map((row) => {
        const content: ReactNode = (
          <>
            <span className="relative min-w-0">
              <span
                aria-hidden
                className="bg-primary/10 absolute inset-y-[-0.125rem] left-[-0.25rem] rounded"
                style={{
                  width: `calc(${(row.weight / longest) * 100}% + 0.25rem)`,
                }}
              />
              <span className="relative block truncate" title={row.label}>
                {row.label}
              </span>
            </span>
            {row.values.map((value, index) => (
              <span
                key={props.columns[index]?.label ?? index}
                className={cn(
                  "text-right whitespace-nowrap tabular-nums",
                  index > 0 && "text-muted-foreground",
                )}
              >
                {value}
              </span>
            ))}
          </>
        );
        const className =
          "grid w-full shrink-0 items-center gap-2 rounded px-2 py-1 text-left text-sm transition-colors";
        const interactive = cn(className, "hover:bg-hover");
        if (row.link) {
          return (
            <a
              key={row.key}
              {...anchor(row.link)}
              data-testid="report-ranking-row"
              className={interactive}
              style={grid}
            >
              {content}
            </a>
          );
        }
        // A row standing for rows with no value ("No area") narrows nothing.
        if (!props.onPick || row.fixed) {
          return (
            <div
              key={row.key}
              data-testid="report-ranking-row"
              className={className}
              style={grid}
            >
              {content}
            </div>
          );
        }
        return (
          <button
            key={row.key}
            type="button"
            data-testid="report-ranking-row"
            aria-pressed={props.picked === row.key}
            className={interactive}
            style={grid}
            onClick={() => props.onPick?.(row)}
          >
            {content}
          </button>
        );
      })}
    </div>
  );
};

export interface ReportsRankingRow {
  /**
   * The value a pick sets the filter to.
   */
  key: string;
  label: string;
  /**
   * What the bar's length says.
   */
  weight: number;
  values: string[];
  /**
   * Never picked: there is no filter for it.
   */
  fixed?: boolean;
  link?: ReportsLink;
}

export default ReportsRanking;
