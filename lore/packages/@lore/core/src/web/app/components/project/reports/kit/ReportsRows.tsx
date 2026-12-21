import { cn, textLinkClassName } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";

import {
  DASHBOARD_FILL_CLASS,
  DASHBOARD_PILL_CLASS,
} from "../../../dashboard/tiles/dashboardTileState.ts";
import ReportsEmpty from "./ReportsEmpty.tsx";
import { type ReportsLink, useReportsAnchor } from "./useReportsAnchor.ts";

export interface ReportsRowsProps {
  rows: ReportsRow[];
  /**
   * What an empty list says, "Nothing here" when absent.
   */
  empty?: string;
  /**
   * The page listing all of them.
   */
  all?: ReportsLink;
}

/**
 * The items behind a figure, each opening its own page (#Q5972): a dashboard
 * `list` tile's rows.
 */
const ReportsRows = (props: ReportsRowsProps) => {
  const { tr } = useI18n();
  const anchor = useReportsAnchor();

  if (props.rows.length === 0) {
    return <ReportsEmpty text={props.empty ?? tr("reports.empty.list")} />;
  }

  return (
    <>
      <ul className="flex min-h-0 w-full flex-1 flex-col overflow-y-auto px-2.5">
        {props.rows.map((row) => (
          <li key={row.key} data-testid="report-row">
            <a
              {...anchor(row.link)}
              className="hover:bg-hover-weak block w-full rounded px-1"
            >
              <span className="flex w-full min-w-0 items-center gap-1.5 py-[3px] text-left">
                {row.reference ? (
                  <span className="bg-muted text-muted-foreground shrink-0 rounded px-1 font-mono text-[10.5px] leading-4">
                    {row.reference}
                  </span>
                ) : null}
                <span
                  className="min-w-0 flex-1 truncate text-[12.5px]"
                  title={row.title}
                >
                  {row.title}
                </span>
                {row.badge ? (
                  <span
                    className={cn(
                      "shrink-0 rounded-full px-1.5 text-[10.5px] leading-4",
                      DASHBOARD_PILL_CLASS[row.state ?? "neutral"],
                    )}
                  >
                    {row.badge}
                  </span>
                ) : null}
                {row.progress ? (
                  <>
                    <span className="text-muted-foreground shrink-0 text-[11px] tabular-nums">
                      {`${row.progress.done}/${row.progress.total}`}
                    </span>
                    <span className="bg-muted relative h-1.5 w-10 shrink-0 overflow-hidden rounded-full">
                      <span
                        className={cn(
                          "absolute inset-y-0 left-0",
                          DASHBOARD_FILL_CLASS[row.state ?? "accent"],
                        )}
                        style={{
                          width: `${row.progress.total ? (row.progress.done / row.progress.total) * 100 : 0}%`,
                        }}
                      />
                    </span>
                  </>
                ) : null}
                {row.meta ? (
                  <span
                    className={cn(
                      "text-muted-foreground max-w-28 shrink-0 truncate text-[11px] tabular-nums",
                      row.progress && "w-12 text-right",
                    )}
                  >
                    {row.meta}
                  </span>
                ) : null}
              </span>
            </a>
          </li>
        ))}
      </ul>
      {props.all ? (
        <div className="shrink-0 px-3.5">
          <a
            {...anchor(props.all)}
            className={cn(textLinkClassName, "text-xs")}
          >
            {tr("reports.tile.seeAll")}
          </a>
        </div>
      ) : null}
    </>
  );
};

export interface ReportsRow {
  key: string | number;
  /**
   * `Q12`, `E3`: the typed reference, drawn as a chip.
   */
  reference?: string;
  title: string;
  badge?: string;
  state?: keyof typeof DASHBOARD_PILL_CLASS;
  progress?: { done: number; total: number };
  meta?: string;
  link: ReportsLink;
}

export default ReportsRows;
