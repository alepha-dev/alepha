import { cn } from "@alepha/ui";
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import type { ReportsCsvRow } from "../../../../services/ReportsCsv.ts";
import { REPORTS_SWATCH_CLASS, type ReportsColor } from "./reportsColors.ts";
import type { ReportsTileMetric } from "./ReportsTileAddToDashboard.tsx";
import ReportsTileMenu from "./ReportsTileMenu.tsx";

export interface ReportsTileProps {
  icon: LucideIcon;
  title: string;
  /**
   * How much of the grid it takes: a figure, half a row as tall as
   * a figure, half a row, or a whole one.
   */
  size?: "figure" | "wide" | "half" | "full";
  legend?: ReportsLegendEntry[];
  /**
   * What sits at the end of the header: the tile's own switch.
   */
  control?: ReactNode;
  /**
   * What the tile draws, as rows. Without it the tile has no menu.
   */
  csv?: readonly ReportsCsvRow[];
  /**
   * The dashboard metric showing the same thing, when there is one.
   */
  metric?: ReportsTileMetric;
  children: ReactNode;
}

/**
 * One tile of a report: `DashboardCard`'s look, without what curating a board
 * needs (#Q5972).
 */
const ReportsTile = (props: ReportsTileProps) => {
  const Icon = props.icon;
  return (
    <section
      data-testid="report-tile"
      aria-label={props.title}
      className={cn(
        "group/tile bg-card relative flex min-w-0 flex-col gap-2.5 rounded-xl py-3.5 shadow-[inset_0_0_0_1px_var(--border)] transition-shadow hover:shadow-[inset_0_0_0_1px_var(--border-hover)] max-sm:row-auto max-sm:max-h-[420px]",
        props.size === "wide" && "@min-[641px]:col-span-2",
        props.size === "half" && "row-span-2 @min-[641px]:col-span-2",
        props.size === "full" &&
          "row-span-3 @min-[641px]:col-span-2 @min-[900px]:col-span-4",
      )}
    >
      <div className="flex h-6 shrink-0 items-center gap-2 px-3.5">
        <Icon className="text-muted-foreground size-3.5 shrink-0" />
        <h3 className="text-muted-foreground truncate text-[11.5px] font-medium tracking-[0.05em] uppercase">
          {props.title}
        </h3>
        <span className="flex-1" />
        {props.legend ? (
          <span className="flex shrink-0 items-center gap-2 @min-[641px]:gap-3">
            {props.legend.map((entry) => (
              <span
                key={entry.label}
                className="text-muted-foreground inline-flex items-center gap-1.5 text-xs"
              >
                {entry.dashed ? (
                  <svg
                    aria-hidden
                    viewBox="0 0 15 2"
                    className="h-0.5 w-[15px] shrink-0"
                  >
                    <line
                      x1="0"
                      x2="15"
                      y1="1"
                      y2="1"
                      strokeWidth="2"
                      strokeDasharray="4 1.5"
                      className="stroke-[oklch(70%_0_0)] dark:stroke-[oklch(55%_0_0)]"
                    />
                  </svg>
                ) : (
                  <span
                    aria-hidden
                    className={cn(
                      "size-2 shrink-0 rounded-[2px]",
                      REPORTS_SWATCH_CLASS[entry.color],
                    )}
                  />
                )}
                {entry.label}
              </span>
            ))}
          </span>
        ) : null}
        {props.control}
        {props.csv ? (
          <ReportsTileMenu
            title={props.title}
            csv={props.csv}
            metric={props.metric}
          />
        ) : null}
      </div>
      {props.children}
    </section>
  );
};

export interface ReportsLegendEntry {
  label: string;
  color: ReportsColor;
  /**
   * The previous period, drawn as a dashed line.
   */
  dashed?: boolean;
}

export default ReportsTile;
