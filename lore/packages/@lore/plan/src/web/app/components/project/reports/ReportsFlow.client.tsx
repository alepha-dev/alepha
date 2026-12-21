import type {
  ReportsFlow as ReportsFlowData,
  ReportsUrl,
} from "@lore/core/schemas";
import {
  ReportsBarChart,
  ReportsEmpty,
  ReportsFigureTile,
  ReportsGrid,
  ReportsRanking,
  type ReportsRow,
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
  ChartNoAxesColumn,
  CircleCheck,
  CircleDot,
  Hourglass,
  List,
  ListOrdered,
  Timer,
} from "lucide-react";
import { useState } from "react";

export interface ReportsFlowProps {
  flow: ReportsFlowData;
  url: ReportsUrl;
}

/**
 * Reports "Flow" tab (#Q5974): how fast work moves, what it is made of, and
 * the quests behind it.
 */
const ReportsFlow = (props: ReportsFlowProps) => {
  const { tr } = useI18n();
  const format = useReportsFormat();
  const pick = useReportsPick(props.url);
  const [by, setBy] = useState<keyof ReportsFlowData["by"]>("area");
  const [list, setList] =
    useState<keyof ReportsFlowData["quests"]>("inProgress");
  const { flow } = props;

  const count = (value?: number) => format.count(value);
  const duration = (value?: number) => format.duration(value);

  const nameOf = (row: ReportsFlowData["by"]["area"][number]) => {
    if (!row.key) {
      return tr(`reports.flow.none.${by}`);
    }
    return by === "priority"
      ? tr(`dashboard.filterValue.${row.key}`)
      : (row.label ?? row.key);
  };
  const shares = flow.by[by].map((row) => ({ ...row, name: nameOf(row) }));

  const rows: ReportsRow[] = flow.quests[list].map((quest) => ({
    key: quest.shortId,
    reference: `Q${quest.shortId}`,
    title: quest.title,
    meta: format.duration(quest.minutes),
    link: {
      route: "projectQuest",
      params: { shortId: String(quest.shortId) },
    },
    ...(list === "inProgress"
      ? quest.state
        ? {
            badge: tr(`reports.flow.state.${quest.state}`),
            state: quest.state === "held" ? "warn" : "accent",
          }
        : {}
      : list === "toDo"
        ? {
            badge: tr(`dashboard.filterValue.${quest.priority}`),
            state: quest.priority === "high" ? "bad" : "neutral",
          }
        : { badge: String(quest.size) }),
  }));

  const spread = flow.spread.map((bucket) => ({
    x: tr(`reports.spread.${bucket.key}`),
    quests: bucket.quests,
    before: bucket.before,
  }));
  const compared = flow.spread.some((bucket) => bucket.before !== undefined);
  const beforeLabel = tr("reports.legend.before");

  return (
    <ReportsGrid>
      <ReportsFigureTile
        icon={CircleCheck}
        title={tr("reports.flow.completed")}
        metric={{ key: "completedThisWeek" }}
        figure={flow.completed}
        format={count}
        footer={format.countFooter(flow.completed, flow.period.days)}
      />
      <ReportsFigureTile
        icon={Timer}
        title={tr("reports.flow.cycle")}
        metric={{ key: "cycleTime" }}
        figure={flow.cycle}
        format={duration}
        footer={format.withinFooter(flow.cycleP85)}
      />
      <ReportsFigureTile
        icon={Hourglass}
        title={tr("reports.flow.lead")}
        figure={flow.lead}
        format={duration}
        footer={format.withinFooter(flow.leadP85)}
      />
      <ReportsFigureTile
        icon={CircleDot}
        title={tr("reports.flow.open")}
        metric={{ key: "activeQuests" }}
        figure={flow.open}
        format={count}
        footer={tr("reports.flow.open.footer", {
          args: [count(flow.inProgress), count(flow.toDo)],
        })}
      />
      <ReportsSeriesTile
        icon={ChartColumn}
        title={tr("reports.flow.completedAndCreated")}
        metric={{ key: "completedPerWeek" }}
        period={flow.period}
        series={[
          {
            key: "completed",
            label: tr("reports.flow.completed"),
            color: "first",
            points: flow.completed.series ?? [],
          },
          {
            key: "created",
            label: tr("reports.flow.created"),
            color: "second",
            points: flow.created,
          },
        ]}
        before={flow.completed.before}
      />
      <ReportsTile
        icon={ListOrdered}
        title={tr("reports.flow.completedBy")}
        metric={{ key: "questBreakdown" }}
        size="half"
        csv={shares.map((row) => ({
          name: row.name,
          quests: row.quests,
          medianMinutes: row.minutes,
        }))}
        control={
          <ReportsSwitch
            label={tr("reports.flow.completedBy")}
            value={by}
            onChange={setBy}
            options={[
              { value: "area", label: tr("reports.filter.area") },
              { value: "release", label: tr("reports.filter.release") },
              { value: "priority", label: tr("reports.filter.priority") },
              { value: "size", label: tr("reports.filter.size") },
              { value: "tag", label: tr("reports.filter.tag") },
            ]}
          />
        }
      >
        <ReportsRanking
          columns={[
            { label: tr("reports.column.quests") },
            { label: tr("reports.column.median") },
          ]}
          rows={shares.map((row) => ({
            key: row.key,
            label: row.name,
            weight: row.quests,
            values: [count(row.quests), duration(row.minutes)],
            fixed: !row.key,
          }))}
          {...pick(by === "release" ? "releaseId" : by)}
        />
      </ReportsTile>
      <ReportsTile
        icon={ChartNoAxesColumn}
        title={tr("reports.flow.spread")}
        size="half"
        csv={spread.map(({ x, ...row }) => ({ time: x, ...row }))}
        legend={[
          { label: tr("reports.column.quests"), color: "first" },
          ...(compared
            ? [{ label: beforeLabel, color: "muted" as const, dashed: true }]
            : []),
        ]}
      >
        {spread.some((row) => row.quests || row.before) ? (
          <ReportsBarChart
            categories
            label={tr("reports.flow.spread")}
            data={spread}
            series={[
              {
                key: "quests",
                label: tr("reports.column.quests"),
                color: "first",
              },
            ]}
            before={
              compared ? { key: "before", label: beforeLabel } : undefined
            }
            format={count}
          />
        ) : (
          <ReportsEmpty text={tr("reports.empty.period")} />
        )}
      </ReportsTile>
      <ReportsTile
        icon={List}
        title={tr("reports.column.quests")}
        size="half"
        csv={flow.quests[list].map((quest) => ({
          quest: quest.shortId,
          title: quest.title,
          minutes: Math.round(quest.minutes),
        }))}
        control={
          <ReportsSwitch
            label={tr("reports.column.quests")}
            value={list}
            onChange={setList}
            options={[
              {
                value: "inProgress",
                label: tr("reports.flow.list.inProgress"),
              },
              { value: "slowest", label: tr("reports.flow.list.slowest") },
              { value: "toDo", label: tr("reports.flow.list.toDo") },
            ]}
          />
        }
      >
        <ReportsRows
          rows={rows}
          all={{
            route: "projectQuests",
            query: {
              status:
                list === "inProgress"
                  ? "in_progress"
                  : list === "toDo"
                    ? "todo"
                    : "completed",
              ...(props.url.area ? { area: props.url.area } : {}),
              ...(props.url.tag ? { tag: props.url.tag } : {}),
              ...(props.url.releaseId ? { release: props.url.releaseId } : {}),
            },
          }}
        />
      </ReportsTile>
    </ReportsGrid>
  );
};

export default ReportsFlow;
