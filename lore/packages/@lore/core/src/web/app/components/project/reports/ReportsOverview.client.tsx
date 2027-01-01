import { useI18n } from "alepha/react/i18n";
import {
  BookOpen,
  Bug,
  ChartColumn,
  CircleCheck,
  Flag,
  Inbox,
  Package,
  Rocket,
  ShieldCheck,
  Terminal,
  Timer,
  TriangleAlert,
} from "lucide-react";

import type {
  ReportsAttention,
  ReportsOverview as ReportsOverviewData,
} from "../../../../../api/schemas/reportsOverviewSchema.ts";
import ReportsEmpty from "./kit/ReportsEmpty.tsx";
import ReportsFigureTile, {
  type ReportsFigureTileProps,
} from "./kit/ReportsFigureTile.tsx";
import ReportsGrid from "./kit/ReportsGrid.tsx";
import ReportsRows, { type ReportsRow } from "./kit/ReportsRows.tsx";
import ReportsSeriesTile from "./kit/ReportsSeriesTile.tsx";
import ReportsTile from "./kit/ReportsTile.tsx";
import { useReportsFormat } from "./kit/useReportsFormat.ts";

export interface ReportsOverviewProps {
  overview: ReportsOverviewData;
}

/**
 * Reports "Overview" tab (#Q5981): a figure of every module the project has,
 * each opening its tab, and what needs a look.
 */
const ReportsOverview = (props: ReportsOverviewProps) => {
  const { tr } = useI18n();
  const format = useReportsFormat();
  const { flow, feedback, release, jobs, delivery, quality, build, folios } =
    props.overview;

  const count = (value?: number) => format.count(value);
  const duration = (value?: number) => format.duration(value);
  const percent = (value?: number) => format.percent(value);

  const tiles: ReportsFigureTileProps[] = [];
  if (flow) {
    tiles.push(
      {
        route: "reportsFlow",
        icon: CircleCheck,
        title: tr("reports.overview.completed"),
        figure: flow.completed,
        format: count,
        footer:
          flow.completed.previous === undefined
            ? tr("reports.overview.open", { args: [count(flow.open)] })
            : format.countFooter(flow.completed, flow.period.days),
      },
      {
        route: "reportsFlow",
        icon: Timer,
        title: tr("reports.overview.cycle"),
        figure: flow.cycle,
        format: duration,
        footer: format.withinFooter(flow.cycleP85),
      },
    );
  }
  if (feedback) {
    tiles.push({
      route: "reportsFeedback",
      icon: Inbox,
      title: tr("reports.overview.feedback"),
      figure: feedback.received,
      format: count,
      footer:
        feedback.answered === undefined
          ? undefined
          : tr("reports.overview.answered", {
              args: [duration(feedback.answered)],
            }),
    });
  }
  if (release) {
    const share = release.total ? (release.done / release.total) * 100 : 0;
    tiles.push({
      route: "reportsReleases",
      icon: Flag,
      title: tr("reports.overview.release", { args: [release.name] }),
      figure: { value: share },
      format: percent,
      progress: share,
      footer: tr("reports.overview.questsDone", {
        args: [count(release.done), count(release.total)],
      }),
    });
  }
  if (jobs) {
    const succeeded = tr("reports.overview.succeeded", {
      args: [percent(jobs.succeeded)],
    });
    tiles.push({
      route: "reportsAgents",
      icon: Terminal,
      title: tr("reports.overview.jobs"),
      // A project whose first job is in the period has nothing to compare to.
      figure: jobs.since ? { ...jobs.jobs, previous: undefined } : jobs.jobs,
      format: count,
      footer:
        jobs.succeeded === undefined
          ? undefined
          : jobs.since
            ? tr("reports.overview.since", {
                args: [succeeded, format.date(jobs.since)],
              })
            : succeeded,
    });
  }
  if (delivery) {
    tiles.push(
      {
        route: "reportsDelivery",
        icon: Rocket,
        title: tr("reports.overview.deploys"),
        figure: delivery.deploys,
        format: count,
        footer: tr("reports.overview.failed", {
          args: [count(delivery.failed)],
        }),
      },
      {
        route: "reportsDelivery",
        icon: Bug,
        title: tr("reports.overview.errors"),
        figure: {
          value: delivery.errorsOpen,
          series: delivery.errorsOpened.series,
        },
        format: count,
        footer: tr("reports.overview.openedFixed", {
          args: [
            count(delivery.errorsOpened.value),
            count(delivery.errorsFixed),
          ],
        }),
      },
    );
  }
  if (quality) {
    tiles.push({
      route: "reportsQuality",
      icon: ShieldCheck,
      title: tr("reports.overview.coverage"),
      figure: quality.coverage,
      format: percent,
      zoom: true,
      footer: quality.failing
        ? tr("reports.overview.testsFailing", {
            args: [count(quality.tests), count(quality.failing)],
          })
        : tr("reports.overview.testsPassing", { args: [count(quality.tests)] }),
    });
  }
  if (build) {
    tiles.push(
      {
        route: "reportsBuild",
        icon: Timer,
        title: tr("reports.build.verify"),
        figure: build.verify,
        format: (value) => format.seconds(value),
        zoom: true,
        footer: tr("reports.quality.on", {
          args: [
            build.branch,
            build.machine ?? tr("reports.build.machine.unknown"),
          ],
        }),
      },
      {
        route: "reportsBuild",
        icon: Package,
        title: tr("reports.build.total"),
        figure: build.packed,
        format: (value) => format.bytes(value),
        delta: format.change(build.packed.value, build.packed.previous, (it) =>
          format.bytes(it),
        ),
        zoom: true,
        footer: build.branch,
      },
    );
  }
  if (folios) {
    tiles.push({
      route: "reportsFolios",
      icon: BookOpen,
      title: tr("reports.overview.folios"),
      figure: { value: folios.total, series: folios.created.series },
      format: count,
      footer: tr("reports.overview.foliosCreated", {
        args: [count(folios.created.value)],
      }),
    });
  }

  if (tiles.length === 0) {
    return <ReportsEmpty text={tr("reports.overview.empty")} />;
  }

  const row = (it: ReportsAttention): ReportsRow => {
    const quest = {
      key: `${it.kind}-${it.id}`,
      reference: `Q${it.id}`,
      title: it.title,
      link: { route: "projectQuest", params: { shortId: it.id } },
    };
    switch (it.kind) {
      case "blocker":
        return {
          ...quest,
          badge: tr("reports.overview.blocks", { args: [count(it.count)] }),
          state: "warn",
        };
      case "error":
        return {
          key: `error-${it.id}`,
          reference: `B${it.id}`,
          title: it.title,
          badge: tr("reports.overview.errorOpen"),
          state: "bad",
          meta:
            it.count === 1
              ? tr("reports.overview.times.one")
              : tr("reports.overview.times", { args: [count(it.count)] }),
          link: { route: "projectError", params: { errorId: it.id } },
        };
      case "job":
        return {
          key: `job-${it.id}`,
          title: it.title,
          badge: tr("reports.overview.jobFailed"),
          state: "bad",
          ...(it.at ? { meta: format.date(it.at.slice(0, 10)) } : {}),
          link: { route: "projectJob", params: { jobId: it.id } },
        };
      case "quest":
        return {
          ...quest,
          badge: tr("reports.overview.inProgress"),
          meta: duration(it.minutes),
        };
    }
  };

  return (
    <ReportsGrid>
      {/* Two rows of four, where the folios fill the place of a module that is
          off, and a third one with Build (#Q6818). */}
      {tiles.slice(0, build ? 12 : 8).map((tile) => (
        <ReportsFigureTile key={tile.title} {...tile} />
      ))}
      {flow ? (
        <ReportsSeriesTile
          icon={ChartColumn}
          title={tr("reports.overview.completedAndCreated")}
          metric={{ key: "completedPerWeek" }}
          period={flow.period}
          series={[
            {
              key: "completed",
              label: tr("reports.overview.completed"),
              color: "first",
              points: flow.completed.series ?? [],
            },
            {
              key: "created",
              label: tr("reports.overview.created"),
              color: "second",
              points: flow.created,
            },
          ]}
          before={flow.completed.before}
        />
      ) : null}
      <ReportsTile
        icon={TriangleAlert}
        title={tr("reports.overview.attention")}
        size="half"
      >
        <ReportsRows
          rows={props.overview.attention.map(row)}
          empty={tr("reports.overview.attention.none")}
        />
      </ReportsTile>
    </ReportsGrid>
  );
};

export default ReportsOverview;
