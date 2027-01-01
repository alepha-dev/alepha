import { useI18n } from "alepha/react/i18n";
import { useRouter } from "alepha/react/router";
import { ArrowDownRight, ArrowUpRight, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import type { ReportsFigure } from "../../../../../../api/schemas/reportsFigureSchema.ts";
import DashboardSparkline from "../../../dashboard/tiles/DashboardSparkline.tsx";
import type { ReportsDelta } from "./ReportsFormat.ts";
import ReportsTile from "./ReportsTile.tsx";
import type { ReportsTileMetric } from "./ReportsTileAddToDashboard.tsx";
import { useReportsAnchor } from "./useReportsAnchor.ts";
import { useReportsFormat } from "./useReportsFormat.ts";

export interface ReportsFigureTileProps {
  icon: LucideIcon;
  title: string;
  size?: "figure" | "wide";
  figure: ReportsFigure;
  /**
   * How the value, and the readings of its line, are written.
   */
  format: (value?: number) => string;
  /**
   * The change against the previous period, when a percentage is not it.
   */
  delta?: ReportsDelta;
  /**
   * 0 to 100, drawn as a bar in place of the line.
   */
  progress?: number;
  /**
   * Start the line at its lowest reading rather than at zero: for a coverage
   * or a count of tests, whose whole life is in the last few percent.
   */
  zoom?: boolean;
  footer?: string;
  /**
   * The dashboard metric showing the same thing, when there is one.
   */
  metric?: ReportsTileMetric;
  /**
   * The tab behind the figure. The tile then opens it, and has no menu.
   */
  route?: string;
}

/**
 * One figure of a report: the number, its change, its line and a line of
 * context (#Q5972).
 */
const ReportsFigureTile = (props: ReportsFigureTileProps) => {
  const { tr } = useI18n();
  const format = useReportsFormat();
  const router = useRouter();
  const anchor = useReportsAnchor();
  const { figure } = props;
  const value = props.format(figure.value);
  // "1.9 h", "86%": the unit reads second, so it is drawn second.
  const [, amount = value, unit = ""] =
    /^([^A-Za-z%]*\d[^A-Za-z%]*?)(\s*[A-Za-z%].*)?$/.exec(value) ?? [];
  const delta = props.delta ?? format.delta(figure.value, figure.previous);
  const line = (figure.series ?? []).filter((it) => it.value !== undefined);

  const body: ReactNode = (
    <>
      <span className="mt-0.5 flex w-full items-baseline gap-2">
        <span
          data-testid="report-figure"
          className="text-[32px] leading-none font-semibold tracking-[-0.025em] whitespace-nowrap tabular-nums"
        >
          {amount}
          {unit ? (
            <span className="text-muted-foreground text-[20px]">{unit}</span>
          ) : null}
        </span>
        {delta ? (
          <span
            data-testid="report-delta"
            className="text-muted-foreground inline-flex min-w-0 items-center text-xs whitespace-nowrap tabular-nums"
          >
            {delta.direction > 0 ? <ArrowUpRight className="size-3.5" /> : null}
            {delta.direction < 0 ? (
              <ArrowDownRight className="size-3.5" />
            ) : null}
            {delta.text}
          </span>
        ) : null}
      </span>
      {props.progress !== undefined ? (
        <span className="flex w-full flex-1 items-center">
          <span className="bg-muted relative block h-2 w-full overflow-hidden rounded-full">
            <span
              className="bg-primary absolute inset-y-0 left-0"
              style={{ width: `${props.progress}%` }}
            />
          </span>
        </span>
      ) : line.length > 1 ? (
        <DashboardSparkline
          series={(figure.series ?? []).map((point) => ({
            at: point.date,
            value: point.value,
          }))}
          className="min-h-0 flex-1"
          fill={false}
          zoom={props.zoom}
          format={props.format}
        />
      ) : (
        <span className="flex-1" />
      )}
      <span className="text-muted-foreground block min-h-4 w-full shrink-0 truncate text-xs">
        {props.footer}
      </span>
    </>
  );

  const className =
    "flex min-h-0 w-full flex-1 flex-col items-start justify-start gap-1.5 px-3.5 text-left";

  return (
    <ReportsTile
      icon={props.icon}
      title={props.title}
      size={props.size}
      metric={props.metric}
      csv={
        props.route
          ? undefined
          : (figure.series ?? [{ date: "", value: figure.value }]).map(
              (point) => ({ date: point.date, value: point.value }),
            )
      }
    >
      {props.route ? (
        <a
          {...anchor({ route: props.route, query: router.query })}
          aria-label={tr("reports.tile.open", { args: [props.title, value] })}
          className={className}
        >
          {body}
        </a>
      ) : (
        <div className={className}>{body}</div>
      )}
    </ReportsTile>
  );
};

export default ReportsFigureTile;
