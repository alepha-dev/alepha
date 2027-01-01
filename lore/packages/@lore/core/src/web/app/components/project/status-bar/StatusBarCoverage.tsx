import { Badge, cn, Popover, PopoverTrigger } from "@alepha/ui";
import { useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import { ArrowUpRight, ShieldCheck } from "lucide-react";
import { useState } from "react";

import type { ProjectStatusBar } from "../../../../../api/schemas/projectStatusBarSchema.ts";
import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";
import ProjectStatusBarButton from "./ProjectStatusBarButton.tsx";
import ProjectStatusBarPopover from "./ProjectStatusBarPopover.tsx";

export interface StatusBarCoverageProps {
  data?: ProjectStatusBar["coverage"];
}

/**
 * Latest CI test coverage segment for the project status bar (#Q5518), on
 * its left side, which a phone does not show (#Q5842):
 * shows lines coverage % (and delta when available) and opens a popover with
 * lines, statements, functions, branches, and test pass/fail totals. A measure
 * the run does not have reads "-", with an empty bar (#Q6715).
 */
const StatusBarCoverage = (props: StatusBarCoverageProps) => {
  const { tr } = useI18n();
  const [project] = useStore(currentProjectAtom);
  const [open, setOpen] = useState(false);

  const data = props.data;
  if (!data || !project) {
    return null;
  }

  const linesRounded = Math.round(data.lines * 10) / 10;
  const tone =
    data.testsFailed > 0 ? "danger" : data.lines < 60 ? "warning" : "default";

  const metrics = [
    { label: tr("statusBar.cov.lines"), value: data.lines },
    { label: tr("statusBar.cov.statements"), value: data.statements },
    { label: tr("statusBar.cov.functions"), value: data.functions },
    { label: tr("statusBar.cov.branches"), value: data.branches },
  ];

  const barTone = (value: number) =>
    value >= 80 ? "bg-emerald-500" : value >= 60 ? "bg-warning" : "bg-danger";

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <ProjectStatusBarButton
            open={open}
            tone={tone}
            data-testid="status-bar-coverage"
            aria-label={tr("statusBar.cov.title")}
          />
        }
      >
        <ShieldCheck className="size-3 shrink-0" />
        <span>
          {tr("statusBar.cov.short")} {linesRounded}%
        </span>
        {data.deltaLines !== undefined && data.deltaLines !== 0 && (
          <span
            className={cn(
              "text-[10px]",
              data.deltaLines > 0 ? "text-success-text" : "text-danger-text",
            )}
          >
            {data.deltaLines > 0 ? `+${data.deltaLines}` : data.deltaLines}%
          </span>
        )}
      </PopoverTrigger>
      <ProjectStatusBarPopover
        align="start"
        className="w-72"
        data-testid="status-bar-coverage-popover"
      >
        <div className="flex items-center justify-between gap-2 border-b px-3 py-2">
          <span className="text-xs font-semibold">
            {tr("statusBar.cov.title")}
          </span>
          <div className="flex items-center gap-1.5">
            <Badge
              variant="tint"
              tone="neutral"
              className="h-4 px-1.5 font-mono text-[10px]"
            >
              {data.branch}
            </Badge>
            <span className="text-muted-foreground font-mono text-[10px]">
              {data.commitSha.slice(0, 7)}
            </span>
          </div>
        </div>
        <div className="flex flex-col gap-2 px-3 py-2.5">
          {metrics.map((metric) => {
            const pct =
              metric.value === undefined
                ? undefined
                : Math.max(0, Math.min(100, metric.value));
            return (
              <div key={metric.label} className="flex flex-col gap-1">
                <div className="flex items-center justify-between text-xs tabular-nums">
                  <span className="text-muted-foreground">{metric.label}</span>
                  <span className="font-medium">
                    {pct === undefined ? "-" : `${Math.round(pct * 10) / 10}%`}
                  </span>
                </div>
                <div className="bg-muted h-1.5 w-full overflow-hidden rounded-full">
                  {pct === undefined ? null : (
                    <div
                      className={cn(
                        "h-full rounded-full transition-all",
                        barTone(pct),
                      )}
                      style={{ width: `${pct}%` }}
                    />
                  )}
                </div>
              </div>
            );
          })}
          <div className="text-muted-foreground mt-1 flex items-center justify-between border-t pt-2 text-[11px] tabular-nums">
            <span>
              {tr("statusBar.cov.tests", {
                args: [String(data.testsPassed), String(data.testsTotal)],
              })}
              {data.testsFailed > 0 && (
                <span className="text-danger-text ms-1 font-medium">
                  ·{" "}
                  {tr("statusBar.cov.failed", {
                    args: [String(data.testsFailed)],
                  })}
                </span>
              )}
            </span>
            <span>{data.day}</span>
          </div>
        </div>
        <Link
          href={`/${project.slug}/reports/quality`}
          onClick={() => setOpen(false)}
          className="text-muted-foreground hover:text-foreground flex items-center justify-center gap-1 border-t px-3 py-1.5 text-xs transition-colors"
          data-testid="status-bar-coverage-all"
        >
          {tr("statusBar.cov.viewReport")}
          <ArrowUpRight className="size-3" />
        </Link>
      </ProjectStatusBarPopover>
    </Popover>
  );
};

export default StatusBarCoverage;
