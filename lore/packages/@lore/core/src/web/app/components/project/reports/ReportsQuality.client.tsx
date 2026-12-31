import { useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import {
  ChartLine,
  Flag,
  FlaskConical,
  GitBranch,
  List,
  ShieldCheck,
  Timer,
} from "lucide-react";

import type { QualityReport } from "../../../../../api/schemas/qualityReportSchema.ts";
import type { QualityRunResource } from "../../../../../api/schemas/qualityRunSchema.ts";
import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";
import ReportsFigureTile from "./kit/ReportsFigureTile.tsx";
import ReportsGrid from "./kit/ReportsGrid.tsx";
import ReportsSeriesTile from "./kit/ReportsSeriesTile.tsx";
import ReportsTable from "./kit/ReportsTable.tsx";
import ReportsTile from "./kit/ReportsTile.tsx";
import { useReportsFormat } from "./kit/useReportsFormat.ts";
import ReportsQualityEmpty from "./ReportsQualityEmpty.tsx";
import ReportsQualityStaleness from "./ReportsQualityStaleness.tsx";

export interface ReportsQualityProps {
  quality: QualityReport;
}

/**
 * Reports "Quality" tab (#Q5979): what CI measured on one branch, a point a
 * run. Nothing here is computed from Lore's own rows, so it says which run it
 * read, and when.
 */
const ReportsQuality = (props: ReportsQualityProps) => {
  const { tr } = useI18n();
  const format = useReportsFormat();
  const [project] = useStore(currentProjectAtom);
  const { latest, previous, target, coverageByTag } = props.quality;

  if (!latest) {
    return <ReportsQualityEmpty projectSlug={project?.slug ?? ""} />;
  }

  // Newest first in a table, oldest first on an axis.
  const runs = props.quality.runs;
  const line = (of: (run: QualityRunResource) => number | undefined) =>
    runs.toReversed().map((run) => ({ date: run.day, value: of(run) }));
  const figure = (of: (run: QualityRunResource) => number | undefined) => ({
    value: of(latest),
    ...(previous ? { previous: of(previous) } : {}),
    series: line(of),
  });

  const count = (value?: number) => format.count(value);
  const percent = (value?: number) => format.percent(value, 1);
  const minutes = (run: QualityRunResource) => run.durationMs / 60_000;
  const measured = tr("reports.quality.on", {
    args: [latest.branch, format.date(latest.day)],
  });
  const lines = figure((run) => run.coverageLines);
  const branches = figure((run) => run.coverageBranches);
  const tests = figure((run) => run.testsTotal);
  const time = figure(minutes);
  const period = { grain: "day" as const };

  return (
    <ReportsGrid>
      <ReportsFigureTile
        icon={ShieldCheck}
        title={tr("reports.quality.lineCoverage")}
        metric={{ key: "qualityTrend" }}
        figure={lines}
        format={percent}
        delta={format.points(lines.value, lines.previous)}
        zoom
        footer={
          target === undefined
            ? measured
            : tr("reports.quality.withTarget", {
                args: [measured, format.percent(target)],
              })
        }
      />
      <ReportsFigureTile
        icon={GitBranch}
        title={tr("reports.quality.branchCoverage")}
        figure={branches}
        format={percent}
        delta={format.points(branches.value, branches.previous)}
        zoom
        footer={measured}
      />
      <ReportsFigureTile
        icon={FlaskConical}
        title={tr("reports.quality.tests")}
        figure={tests}
        format={count}
        zoom
        footer={
          latest.testsFailed
            ? tr("reports.quality.failing", {
                args: [count(latest.testsFailed)],
              })
            : tr("reports.quality.failing.none")
        }
      />
      <ReportsFigureTile
        icon={Timer}
        title={tr("reports.quality.runTime")}
        figure={time}
        format={(value) => format.seconds(value)}
        zoom
        footer={tr("reports.quality.latestRun")}
      />
      <ReportsSeriesTile
        icon={ChartLine}
        title={tr("reports.quality.coverageOn", { args: [latest.branch] })}
        period={period}
        kind="lines"
        zoom
        gaps
        format={percent}
        series={[
          {
            key: "lines",
            label: tr("reports.quality.lines"),
            color: "first",
            points: lines.series,
          },
          // No branch coverage in any run is no line, so no legend for it.
          ...(branches.series.some((point) => point.value !== undefined)
            ? [
                {
                  key: "branches",
                  label: tr("reports.quality.branches"),
                  color: "second" as const,
                  points: branches.series,
                },
              ]
            : []),
        ]}
      />
      <ReportsSeriesTile
        icon={ChartLine}
        title={tr("reports.quality.testsOn", { args: [latest.branch] })}
        period={period}
        kind="lines"
        zoom
        series={[
          {
            key: "tests",
            label: tr("reports.quality.tests"),
            color: "first",
            points: tests.series,
          },
        ]}
      />
      <ReportsTile
        icon={Flag}
        title={tr("reports.quality.byRelease")}
        size="half"
        csv={coverageByTag.map((it) => ({
          release: it.tag,
          day: it.day,
          lines: it.coverage,
        }))}
      >
        <ReportsTable
          columns={[
            tr("reports.quality.release"),
            tr("reports.quality.day"),
            tr("reports.quality.lines"),
          ]}
          rows={coverageByTag.map((it) => ({
            key: it.tag,
            cells: [it.tag, format.date(it.day), percent(it.coverage)],
          }))}
        />
      </ReportsTile>
      <ReportsTile
        icon={List}
        title={tr("reports.quality.runs")}
        size="half"
        control={<ReportsQualityStaleness latest={latest} />}
        csv={runs.map((run) => ({
          day: run.day,
          commit: run.commitSha,
          lines: run.coverageLines,
          branches: run.coverageBranches,
          tests: run.testsTotal,
          failed: run.testsFailed,
          seconds: Math.round(run.durationMs / 1000),
        }))}
      >
        <ReportsTable
          columns={[
            tr("reports.quality.day"),
            tr("reports.quality.lines"),
            tr("reports.quality.branches"),
            tr("reports.quality.tests"),
            tr("reports.quality.runTime"),
          ]}
          rows={runs.map((run) => ({
            key: run.id,
            cells: [
              format.date(run.day),
              percent(run.coverageLines),
              percent(run.coverageBranches),
              count(run.testsTotal),
              format.seconds(minutes(run)),
            ],
          }))}
        />
      </ReportsTile>
    </ReportsGrid>
  );
};

export default ReportsQuality;
