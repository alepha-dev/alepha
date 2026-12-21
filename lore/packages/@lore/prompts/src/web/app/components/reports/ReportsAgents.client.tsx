import type {
  ReportsAgents as ReportsAgentsData,
  ReportsUrl,
} from "@lore/core/schemas";
import {
  ReportsFigureTile,
  ReportsGrid,
  ReportsRanking,
  ReportsRows,
  ReportsSeriesTile,
  ReportsSwitch,
  ReportsTile,
  useReportsFormat,
  useReportsPick,
} from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import {
  ChartColumn,
  CircleCheck,
  CircleX,
  Coins,
  ListOrdered,
  Terminal,
  Timer,
} from "lucide-react";
import { useState } from "react";

export interface ReportsAgentsProps {
  agents: ReportsAgentsData;
  url: ReportsUrl;
}

/**
 * Reports "Agents" tab (#Q5977): what the project's agent jobs did, how long
 * they ran and how many tokens they wrote.
 */
const ReportsAgents = (props: ReportsAgentsProps) => {
  const { tr } = useI18n();
  const format = useReportsFormat();
  const pick = useReportsPick(props.url);
  const [by, setBy] = useState<keyof ReportsAgentsData["by"]>("prompt");
  const { agents: report } = props;

  const count = (value?: number) => format.count(value);
  const tokens = (value?: number) => format.tokens(value);
  const jobs = report.jobs.value ?? 0;
  const since = report.since
    ? tr("reports.agents.since", { args: [format.date(report.since)] })
    : undefined;
  const shares = report.by[by].map((row) => ({
    ...row,
    name: !row.key
      ? tr("reports.agents.none.machine")
      : by === "startedBy"
        ? tr(`reports.agents.startedBy.${row.key}`)
        : row.key,
  }));

  return (
    <ReportsGrid>
      <ReportsFigureTile
        icon={Terminal}
        title={tr("reports.agents.jobs")}
        figure={report.jobs}
        format={count}
        footer={since ?? format.countFooter(report.jobs, report.period.days)}
      />
      <ReportsFigureTile
        icon={CircleCheck}
        title={tr("reports.agents.succeeded")}
        figure={report.succeeded}
        format={(value) => format.percent(value)}
        delta={format.points(report.succeeded.value, report.succeeded.previous)}
        zoom
        footer={tr("reports.agents.succeeded.footer", {
          args: [count(report.failed), count(report.cancelled)],
        })}
      />
      <ReportsFigureTile
        icon={Timer}
        title={tr("reports.agents.runTime")}
        figure={report.runTime}
        format={(value) => format.duration(value)}
        footer={tr("reports.agents.runTime.footer", {
          args: [count(report.runMinutes / 60)],
        })}
      />
      <ReportsFigureTile
        icon={Coins}
        title={tr("reports.agents.tokens")}
        figure={report.tokens}
        format={tokens}
        footer={
          jobs
            ? tr("reports.agents.tokens.footer", {
                args: [tokens((report.tokens.value ?? 0) / jobs)],
              })
            : undefined
        }
      />
      <ReportsSeriesTile
        icon={ChartColumn}
        title={tr("reports.agents.jobs")}
        period={report.period}
        kind="stacked"
        series={[
          {
            key: "succeeded",
            label: tr("reports.agents.result.succeeded"),
            color: "first",
            points: report.results.succeeded,
          },
          {
            key: "failed",
            label: tr("reports.agents.result.failed"),
            color: "danger",
            points: report.results.failed,
          },
          {
            key: "cancelled",
            label: tr("reports.agents.result.cancelled"),
            color: "muted",
            points: report.results.cancelled,
          },
        ]}
      />
      <ReportsTile
        icon={ListOrdered}
        title={tr("reports.agents.jobsBy")}
        size="half"
        csv={shares.map((row) => ({
          name: row.name,
          jobs: row.jobs,
          failed: row.failed,
          medianMinutes: row.minutes,
          outputTokens: row.tokens,
        }))}
        control={
          <ReportsSwitch
            label={tr("reports.agents.jobsBy")}
            value={by}
            onChange={setBy}
            options={[
              { value: "prompt", label: tr("reports.filter.prompt") },
              { value: "machine", label: tr("reports.filter.machine") },
              { value: "startedBy", label: tr("reports.filter.startedBy") },
            ]}
          />
        }
      >
        <ReportsRanking
          columns={[
            { label: tr("reports.agents.jobs"), width: "3rem" },
            { label: tr("reports.agents.result.failed"), width: "3.2rem" },
            { label: tr("reports.column.median"), width: "3.8rem" },
            { label: tr("reports.agents.tokens.short"), width: "3.6rem" },
          ]}
          rows={shares.map((row) => ({
            key: row.key,
            label: row.name,
            weight: row.jobs,
            values: [
              count(row.jobs),
              row.failed ? count(row.failed) : format.none,
              format.duration(row.minutes),
              tokens(row.tokens),
            ],
            fixed: !row.key,
          }))}
          {...pick(by)}
        />
      </ReportsTile>
      <ReportsSeriesTile
        icon={Coins}
        title={tr("reports.agents.tokens")}
        period={report.period}
        format={tokens}
        series={[
          {
            key: "tokens",
            label: tr("reports.agents.tokens"),
            color: "first",
            points: report.tokens.series ?? [],
          },
        ]}
        before={report.since ? undefined : report.tokens.before}
      />
      <ReportsTile
        icon={CircleX}
        title={tr("reports.agents.failures")}
        size="half"
        csv={report.failures.map((job) => ({
          job: job.id,
          prompt: job.prompt,
          machine: job.machine ?? "",
          queuedAt: job.at,
          reason: job.reason ?? "",
        }))}
      >
        <ReportsRows
          rows={report.failures.map((job) => ({
            key: job.id,
            title: job.reason ? `${job.prompt}: ${job.reason}` : job.prompt,
            ...(job.machine ? { badge: job.machine } : {}),
            meta: format.date(job.at),
            link: { route: "projectJob", params: { jobId: job.id } },
          }))}
          empty={tr("reports.agents.failures.none")}
          all={{
            route: "projectSettingsPromptJobs",
            ...(props.url.prompt
              ? { query: { prompt: props.url.prompt } }
              : {}),
          }}
        />
      </ReportsTile>
    </ReportsGrid>
  );
};

export default ReportsAgents;
