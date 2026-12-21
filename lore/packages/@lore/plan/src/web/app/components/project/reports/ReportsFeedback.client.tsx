import type {
  ReportsFeedback as ReportsFeedbackData,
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
  Clock,
  Inbox,
  ListFilter,
  ListOrdered,
  MessageSquareReply,
  PackageCheck,
  Rocket,
} from "lucide-react";
import { useState } from "react";

import { useFeedbackPageLabel } from "./useFeedbackPageLabel.ts";

export interface ReportsFeedbackProps {
  feedback: ReportsFeedbackData;
  url: ReportsUrl;
}

/**
 * Reports "Feedback" tab (#Q5976): how long people wait, from what they send
 * to what ships.
 */
const ReportsFeedback = (props: ReportsFeedbackProps) => {
  const { tr } = useI18n();
  const format = useReportsFormat();
  const pick = useReportsPick(props.url);
  const pageLabel = useFeedbackPageLabel();
  const [by, setBy] = useState<keyof ReportsFeedbackData["by"]>("page");
  const { feedback: report } = props;
  const { steps } = report;

  const count = (value?: number) => format.count(value);
  const duration = (value?: number) => format.duration(value);
  const shareOf = (value: number) =>
    steps.received ? (value / steps.received) * 100 : undefined;

  const shares = report.by[by].map((row) => ({
    ...row,
    name: !row.key
      ? tr(`reports.feedback.none.${by}`)
      : by === "page"
        ? pageLabel(row.key)
        : row.key,
  }));
  const stages = [
    { key: "received", value: steps.received },
    { key: "accepted", value: steps.accepted },
    { key: "withQuest", value: steps.withQuest },
    { key: "shipped", value: steps.shipped },
  ].map((stage) => ({
    ...stage,
    label: tr(`reports.feedback.step.${stage.key}`),
  }));

  return (
    <ReportsGrid>
      <ReportsFigureTile
        icon={Inbox}
        title={tr("reports.feedback.received")}
        figure={report.received}
        format={count}
        footer={format.countFooter(report.received, report.period.days)}
      />
      <ReportsFigureTile
        icon={MessageSquareReply}
        title={tr("reports.feedback.answered")}
        figure={report.answered}
        format={duration}
        footer={
          report.waiting
            ? tr("reports.feedback.waiting", { args: [count(report.waiting)] })
            : tr("reports.feedback.waiting.none")
        }
      />
      <ReportsFigureTile
        icon={Rocket}
        title={tr("reports.feedback.shipping")}
        figure={report.shipping}
        format={duration}
        footer={format.withinFooter(report.shippingP85)}
      />
      <ReportsFigureTile
        icon={PackageCheck}
        title={tr("reports.feedback.shipped")}
        figure={{ value: shareOf(steps.shipped) }}
        format={(value) => format.percent(value)}
        progress={shareOf(steps.shipped) ?? 0}
        footer={tr("reports.feedback.shippedOf", {
          args: [count(steps.shipped), count(steps.received)],
        })}
      />
      <ReportsSeriesTile
        icon={ChartColumn}
        title={tr("reports.feedback.receivedAndShipped")}
        period={report.period}
        series={[
          {
            key: "received",
            label: tr("reports.feedback.received"),
            color: "first",
            points: report.received.series ?? [],
          },
          {
            key: "shipped",
            label: tr("reports.feedback.shipped"),
            color: "second",
            points: report.shipped,
          },
        ]}
        before={report.received.before}
      />
      <ReportsTile
        icon={ListOrdered}
        title={tr("reports.feedback.receivedBy")}
        size="half"
        csv={shares.map((row) => ({
          name: row.name,
          received: row.received,
          shipped: row.shipped,
          minutesToShip:
            row.minutes === undefined ? "" : Math.round(row.minutes),
        }))}
        control={
          <ReportsSwitch
            label={tr("reports.feedback.receivedBy")}
            value={by}
            onChange={setBy}
            options={[
              { value: "page", label: tr("reports.filter.page") },
              { value: "area", label: tr("reports.filter.area") },
            ]}
          />
        }
      >
        <ReportsRanking
          columns={[
            { label: tr("reports.feedback.received") },
            { label: tr("reports.feedback.shipped") },
            { label: tr("reports.feedback.toShip") },
          ]}
          rows={shares.map((row) => ({
            key: row.key,
            label: row.name,
            weight: row.received,
            values: [
              count(row.received),
              count(row.shipped),
              duration(row.minutes),
            ],
            fixed: !row.key,
          }))}
          {...pick(by)}
        />
      </ReportsTile>
      <ReportsTile
        icon={ListFilter}
        title={tr("reports.feedback.steps")}
        size="half"
        csv={stages.map((stage) => ({
          step: stage.label,
          feedback: stage.value,
        }))}
      >
        <ReportsRanking
          columns={[
            { label: tr("reports.feedback.title") },
            { label: tr("reports.feedback.share") },
          ]}
          rows={
            steps.received
              ? stages.map((stage) => ({
                  key: stage.key,
                  label: stage.label,
                  weight: stage.value,
                  values: [
                    count(stage.value),
                    format.percent(shareOf(stage.value)),
                  ],
                }))
              : []
          }
        />
      </ReportsTile>
      <ReportsTile
        icon={Clock}
        title={tr("reports.feedback.open")}
        metric={{ key: "untriagedFeedback" }}
        size="half"
        csv={report.open.map((row) => ({
          feedback: row.shortId,
          title: row.title,
          state: row.state,
          minutes: Math.round(row.minutes),
        }))}
      >
        <ReportsRows
          rows={report.open.map((row) => ({
            key: row.shortId,
            reference: `P${row.shortId}`,
            title: row.title,
            ...(row.state === "accepted"
              ? {}
              : {
                  badge: tr(`reports.feedback.state.${row.state}`),
                  state: "warn" as const,
                }),
            meta: duration(row.minutes),
            link: {
              route: "projectFeedback",
              query: { feedback: String(row.shortId) },
            },
          }))}
          all={{ route: "projectFeedback" }}
        />
      </ReportsTile>
    </ReportsGrid>
  );
};

export default ReportsFeedback;
