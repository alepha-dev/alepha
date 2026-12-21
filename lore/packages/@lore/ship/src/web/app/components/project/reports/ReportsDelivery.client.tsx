import type {
  ReportsDelivery as ReportsDeliveryData,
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
} from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import {
  Bug,
  ChartColumn,
  CircleDot,
  PanelTop,
  Rocket,
  Wrench,
} from "lucide-react";
import { useState } from "react";

export interface ReportsDeliveryProps {
  delivery: ReportsDeliveryData;
  url: ReportsUrl;
}

/**
 * Reports "Delivery" tab (#Q5978): what was deployed, what broke, and how long
 * it stayed broken.
 *
 * ⚠️ An error's name and message come from whoever sent it: plain text, always.
 */
const ReportsDelivery = (props: ReportsDeliveryProps) => {
  const { tr } = useI18n();
  const format = useReportsFormat();
  const [shown, setShown] =
    useState<keyof ReportsDeliveryData["errors"]>("open");
  const { delivery: report } = props;

  const count = (value?: number) => format.count(value);
  const errors = report.errors[shown];

  return (
    <ReportsGrid>
      <ReportsFigureTile
        icon={Rocket}
        title={tr("reports.delivery.deploys")}
        figure={report.deploys}
        format={count}
        footer={
          report.failed
            ? tr("reports.delivery.failedCount", {
                args: [count(report.failed)],
              })
            : tr("reports.delivery.failedCount.none")
        }
      />
      <ReportsFigureTile
        icon={Bug}
        title={tr("reports.delivery.opened")}
        figure={report.opened}
        format={count}
        footer={format.countFooter(report.opened, report.period.days)}
      />
      <ReportsFigureTile
        icon={Wrench}
        title={tr("reports.delivery.toFix")}
        figure={report.toFix}
        format={(value) => format.duration(value)}
        footer={tr("reports.delivery.toFix.footer", {
          args: [count(report.fixed.value)],
        })}
      />
      <ReportsFigureTile
        icon={CircleDot}
        title={tr("reports.delivery.open")}
        figure={{ value: report.open.count }}
        format={count}
        footer={
          report.open.since
            ? tr("reports.delivery.open.since", {
                args: [format.date(report.open.since)],
              })
            : undefined
        }
      />
      <ReportsSeriesTile
        icon={ChartColumn}
        title={tr("reports.delivery.deploys")}
        metric={{ key: "recentDeployments" }}
        period={report.period}
        kind="stacked"
        series={[
          {
            key: "succeeded",
            label: tr("reports.delivery.succeeded"),
            color: "first",
            points: report.results.succeeded,
          },
          {
            key: "failed",
            label: tr("reports.delivery.failed"),
            color: "danger",
            points: report.results.failed,
          },
        ]}
      />
      <ReportsSeriesTile
        icon={ChartColumn}
        title={tr("reports.delivery.openedAndFixed")}
        metric={{ key: "errorTrend" }}
        period={report.period}
        series={[
          {
            key: "opened",
            label: tr("reports.delivery.series.opened"),
            color: "first",
            points: report.opened.series ?? [],
          },
          {
            key: "fixed",
            label: tr("reports.delivery.series.fixed"),
            color: "second",
            points: report.fixed.series ?? [],
          },
        ]}
        before={report.opened.before}
      />
      <ReportsTile
        icon={PanelTop}
        title={tr("reports.delivery.byApp")}
        size="half"
        csv={report.apps.map((row) => ({
          app: row.app,
          deploys: row.deploys,
          failed: row.failed,
          medianSeconds:
            row.minutes === undefined ? "" : Math.round(row.minutes * 60),
        }))}
      >
        <ReportsRanking
          columns={[
            { label: tr("reports.delivery.deploys") },
            { label: tr("reports.delivery.failed") },
            { label: tr("reports.column.median") },
          ]}
          rows={report.apps.map((row) => ({
            key: row.app,
            label: row.app,
            weight: row.deploys,
            values: [
              count(row.deploys),
              row.failed ? count(row.failed) : format.none,
              format.seconds(row.minutes),
            ],
            link: { route: "projectApps" },
          }))}
        />
      </ReportsTile>
      <ReportsTile
        icon={Bug}
        title={tr("reports.delivery.errors")}
        metric={{ key: "openErrors" }}
        size="half"
        csv={errors.map((row) => ({
          error: row.id,
          name: row.name,
          message: row.message,
          times: row.count,
          state: row.state,
        }))}
        control={
          <ReportsSwitch
            label={tr("reports.delivery.errors")}
            value={shown}
            onChange={setShown}
            options={[
              { value: "open", label: tr("reports.delivery.errors.open") },
              { value: "seen", label: tr("reports.delivery.errors.seen") },
            ]}
          />
        }
      >
        <ReportsRows
          rows={errors.map((row) => ({
            key: row.id,
            reference: `B${row.id}`,
            title: row.message ? `${row.name}: ${row.message}` : row.name,
            badge: tr(`reports.delivery.state.${row.state}`),
            state:
              row.state === "open"
                ? "bad"
                : row.state === "quest"
                  ? "accent"
                  : "ok",
            meta:
              row.count === 1
                ? tr("reports.delivery.times.one")
                : tr("reports.delivery.times", { args: [count(row.count)] }),
            link: {
              route: "projectError",
              params: { errorId: String(row.id) },
            },
          }))}
          empty={tr("reports.delivery.errors.none")}
          all={{ route: "projectErrors" }}
        />
      </ReportsTile>
    </ReportsGrid>
  );
};

export default ReportsDelivery;
