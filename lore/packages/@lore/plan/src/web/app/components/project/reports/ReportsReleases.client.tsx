import { Badge } from "@alepha/ui";
import type {
  ReportsReleases as ReportsReleasesData,
  ReportsUrl,
} from "@lore/core/schemas";
import {
  ReportsBarChart,
  ReportsEmpty,
  ReportsFigureTile,
  ReportsGrid,
  ReportsRows,
  ReportsSeriesTile,
  ReportsTable,
  ReportsTile,
  useReportsFormat,
  useReportsPick,
} from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import {
  ChartColumn,
  ChartLine,
  CircleCheck,
  Flag,
  Layers,
  Package,
  Tag,
  Timer,
} from "lucide-react";

export interface ReportsReleasesProps {
  releases: ReportsReleasesData;
  url: ReportsUrl;
}

/**
 * Reports "Releases" tab (#Q5975): what each release holds and how long it
 * took. A release picked in the bar, the chart or the table turns the tiles to
 * that release.
 */
const ReportsReleases = (props: ReportsReleasesProps) => {
  const { tr } = useI18n();
  const format = useReportsFormat();
  const pick = useReportsPick(props.url)("releaseId");
  const { releases: report } = props;
  const { release, picked } = report;

  const count = (value?: number) => format.count(value);
  const duration = (value?: number) => format.duration(value);
  const share = release?.total ? (release.done / release.total) * 100 : 0;
  const left = release ? release.total - release.done : 0;

  return (
    <ReportsGrid>
      <ReportsFigureTile
        icon={Flag}
        title={
          release
            ? tr("reports.releases.release", { args: [release.name] })
            : tr("reports.releases.next")
        }
        metric={
          release && {
            key: "releaseProgress",
            scope: { kind: "release", releaseId: release.id },
          }
        }
        figure={release ? { value: share } : {}}
        format={(value) => format.percent(value)}
        progress={share}
        footer={
          !release
            ? tr("reports.releases.noneOpen")
            : release.releasedAt
              ? tr("reports.releases.publishedOn", {
                  args: [format.date(release.releasedAt), count(release.done)],
                })
              : tr("reports.releases.questsDone", {
                  args: [count(release.done), count(release.total)],
                })
        }
      />
      {picked ? (
        <>
          <ReportsFigureTile
            icon={CircleCheck}
            title={tr("reports.releases.done")}
            figure={{ value: release?.done, series: picked.done.points }}
            format={count}
            footer={
              left > 0
                ? tr("reports.releases.left", { args: [count(left)] })
                : tr("reports.releases.noneLeft")
            }
          />
          <ReportsFigureTile
            icon={Timer}
            title={tr("reports.releases.cycle")}
            figure={picked.cycle}
            format={duration}
            footer={format.withinFooter(picked.cycleP85)}
          />
        </>
      ) : (
        <>
          <ReportsFigureTile
            icon={Tag}
            title={tr("reports.releases.published")}
            figure={report.published}
            format={count}
            footer={
              report.published.previous === undefined && report.latest
                ? tr("reports.releases.latest", { args: [report.latest] })
                : format.countFooter(report.published, report.period.days)
            }
          />
          <ReportsFigureTile
            icon={Package}
            title={tr("reports.releases.perRelease")}
            figure={report.size}
            format={count}
            footer={
              report.largest
                ? tr("reports.releases.largest", {
                    args: [report.largest.name, count(report.largest.quests)],
                  })
                : undefined
            }
          />
        </>
      )}
      <ReportsFigureTile
        icon={Layers}
        title={tr("reports.releases.epicsCompleted")}
        figure={report.epicsCompleted}
        format={count}
        footer={
          report.epicMinutes === undefined
            ? undefined
            : tr("reports.releases.epicMedian", {
                args: [duration(report.epicMinutes)],
              })
        }
      />
      {picked ? (
        <ReportsSeriesTile
          icon={ChartLine}
          title={tr("reports.releases.doneIn", { args: [release?.name ?? ""] })}
          period={picked.done}
          kind="lines"
          series={[
            {
              key: "done",
              label: tr("reports.releases.done"),
              color: "first",
              points: picked.done.points,
            },
          ]}
        />
      ) : (
        <ReportsTile
          icon={ChartColumn}
          title={tr("reports.releases.perRelease")}
          size="half"
          csv={report.recent.map((row) => ({
            release: row.name,
            quests: row.quests,
          }))}
        >
          {report.recent.length ? (
            <ReportsBarChart
              categories
              label={tr("reports.releases.perRelease")}
              data={report.recent.map((row) => ({
                x: row.name,
                quests: row.quests,
              }))}
              series={[
                {
                  key: "quests",
                  label: tr("reports.column.quests"),
                  color: "first",
                },
              ]}
              format={count}
              onPick={(index) => {
                const row = report.recent[index];
                if (row) {
                  pick.onPick({ key: String(row.id) });
                }
              }}
            />
          ) : (
            <ReportsEmpty text={tr("reports.releases.nonePublished")} />
          )}
        </ReportsTile>
      )}
      <ReportsTile
        icon={Layers}
        title={tr("reports.releases.epics")}
        metric={{ key: "epicsInFlight" }}
        size="half"
        csv={report.epics.map((epic) => ({
          epic: epic.number,
          title: epic.title,
          done: epic.done,
          total: epic.total,
          minutes: epic.minutes === undefined ? "" : Math.round(epic.minutes),
        }))}
      >
        <ReportsRows
          rows={report.epics.map((epic) => ({
            key: epic.number,
            reference: `E${epic.number}`,
            title: epic.title,
            state: epic.status === "completed" ? "ok" : "accent",
            progress: { done: epic.done, total: epic.total },
            meta: duration(epic.minutes),
            link: {
              route: "projectEpic",
              params: { epicNumber: String(epic.number) },
            },
          }))}
          empty={tr("reports.empty.period")}
          all={{ route: "projectEpics" }}
        />
      </ReportsTile>
      <ReportsTile
        icon={Flag}
        title={tr("reports.releases.title")}
        size="full"
        csv={report.releases.map((row) => ({
          release: row.name,
          published: row.releasedAt?.slice(0, 10) ?? "",
          done: row.done,
          total: row.total,
          epics: row.epics,
          openMinutes: Math.round(row.minutes),
          medianMinutes: row.cycle === undefined ? "" : Math.round(row.cycle),
        }))}
      >
        <ReportsTable
          columns={[
            tr("reports.filter.release"),
            tr("reports.releases.published"),
            tr("reports.column.quests"),
            tr("reports.releases.epics"),
            tr("reports.releases.openFor"),
            tr("reports.releases.cycle"),
          ]}
          rows={report.releases.map((row) => ({
            key: String(row.id),
            cells: [
              row.name,
              row.releasedAt ? (
                format.date(row.releasedAt)
              ) : (
                <Badge variant="secondary">
                  {tr(
                    row.draft
                      ? "reports.releases.draft"
                      : "reports.releases.open",
                  )}
                </Badge>
              ),
              row.releasedAt
                ? count(row.done)
                : tr("reports.releases.of", {
                    args: [count(row.done), count(row.total)],
                  }),
              count(row.epics),
              duration(row.minutes),
              duration(row.cycle),
            ],
          }))}
          {...pick}
        />
      </ReportsTile>
    </ReportsGrid>
  );
};

export default ReportsReleases;
