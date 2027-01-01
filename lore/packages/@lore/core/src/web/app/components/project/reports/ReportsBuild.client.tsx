import { useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import {
  Blocks,
  ChartLine,
  FileCode,
  List,
  Package,
  Palette,
  Server,
  Timer,
} from "lucide-react";

import type {
  ReportsBuild as ReportsBuildData,
  ReportsBuildPhase,
} from "../../../../../api/schemas/reportsBuildSchema.ts";
import type { ReportsFigure } from "../../../../../api/schemas/reportsFigureSchema.ts";
import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";
import type { ReportsColor } from "./kit/reportsColors.ts";
import ReportsFigureTile, {
  type ReportsFigureTileProps,
} from "./kit/ReportsFigureTile.tsx";
import ReportsGrid from "./kit/ReportsGrid.tsx";
import ReportsSeriesTile from "./kit/ReportsSeriesTile.tsx";
import ReportsTable from "./kit/ReportsTable.tsx";
import ReportsTile from "./kit/ReportsTile.tsx";
import { useReportsFormat } from "./kit/useReportsFormat.ts";
import ReportsBuildEmpty from "./ReportsBuildEmpty.tsx";

export interface ReportsBuildProps {
  build: ReportsBuildData;
}

/**
 * Reports "Build" tab (#Q6818): what one app weighs, then how long the whole
 * verification and each of its phases take, on one branch.
 */
const ReportsBuild = (props: ReportsBuildProps) => {
  const { tr, l } = useI18n();
  const format = useReportsFormat();
  const [project] = useStore(currentProjectAtom);
  const { branch, app, sizes, verify, phases, runs, period } = props.build;

  if (!branch || props.build.branches.length === 0) {
    return <ReportsBuildEmpty projectSlug={project?.slug ?? ""} />;
  }

  const bytes = (value?: number) => format.bytes(value);
  const count = (value?: number) => format.count(value);
  const seconds = (value?: number) => format.seconds(value);
  const unknown = tr("reports.build.machine.unknown");
  const machine = runs[0] ? (props.build.machine ?? unknown) : undefined;
  const on = tr("reports.quality.on", { args: [branch, app ?? ""] });

  const size = (figure: ReportsFigure) => ({
    figure,
    format: bytes,
    // In bytes: a percentage rounds most changes of a build to nothing.
    delta: format.change(figure.value, figure.previous, bytes),
    zoom: true,
    footer: on,
  });
  const number = (figure: ReportsFigure) => ({
    figure,
    format: count,
    delta: format.change(figure.value, figure.previous, count),
    zoom: true,
    footer: on,
  });
  const tiles: ReportsFigureTileProps[] = sizes
    ? [
        {
          icon: FileCode,
          title: tr("reports.build.clientJs"),
          ...size(sizes.clientJs),
        },
        {
          icon: Palette,
          title: tr("reports.build.clientCss"),
          ...size(sizes.clientCss),
        },
        {
          icon: Server,
          title: tr("reports.build.server"),
          ...size(sizes.server),
        },
        {
          icon: Package,
          title: tr("reports.build.packed"),
          ...size(sizes.packed),
        },
      ]
    : [];

  // A size no run has is no line, so no legend for it. The CSS is a hundredth
  // of the rest, flat at the bottom of this scale: its tile draws it.
  const sizeLines = sizes
    ? [
        {
          key: "packed",
          label: tr("reports.build.packed"),
          color: "first" as const,
          points: sizes.packed.series ?? [],
        },
        {
          key: "server",
          label: tr("reports.build.server"),
          color: "second" as const,
          points: sizes.server.series ?? [],
        },
        {
          key: "clientJs",
          label: tr("reports.build.js"),
          color: "third" as const,
          points: sizes.clientJs.series ?? [],
        },
      ].filter((line) => line.points.some((it) => it.value !== undefined))
    : [];

  // A machine keeps its colour from a phase to the next.
  const machines = [...new Set(runs.map((run) => run.machine ?? ""))].sort(
    (a, b) => a.localeCompare(b),
  );
  const phaseLines = (phase: ReportsBuildPhase) =>
    phase.lines.map((line) => {
      const index = machines.indexOf(line.machine ?? "");
      return {
        key: `machine${index}`,
        label: line.machine ?? unknown,
        color: MACHINE_COLORS[index] ?? ("muted" as const),
        points: line.points,
      };
    });

  return (
    <ReportsGrid>
      {tiles.map((tile) => (
        <ReportsFigureTile key={tile.title} {...tile} />
      ))}
      {sizes ? (
        <>
          <ReportsSeriesTile
            icon={ChartLine}
            title={tr("reports.build.sizes")}
            period={period}
            kind="lines"
            format={bytes}
            series={sizeLines}
          />
          <ReportsFigureTile
            icon={Blocks}
            title={tr("reports.build.chunks")}
            {...number(sizes.clientChunks)}
          />
          <ReportsFigureTile
            icon={Package}
            title={tr("reports.build.dependencies")}
            {...number(sizes.dependencies)}
          />
        </>
      ) : null}
      <ReportsFigureTile
        icon={Timer}
        title={tr("reports.build.verify")}
        size="wide"
        figure={verify}
        format={seconds}
        zoom
        footer={
          machine && tr("reports.quality.on", { args: [branch, machine] })
        }
      />
      {phases.map((phase) => (
        <ReportsSeriesTile
          key={phase.phase}
          icon={Timer}
          title={tr(`reports.build.phase.${phase.phase}`)}
          size="wide"
          period={period}
          kind="lines"
          zoom
          format={seconds}
          series={phaseLines(phase)}
          control={
            <span className="text-foreground shrink-0 text-xs font-medium tabular-nums">
              {seconds(phase.duration.value)}
            </span>
          }
        />
      ))}
      <ReportsTile
        icon={List}
        title={tr("reports.quality.runs")}
        size="full"
        control={
          props.build.pushedAt && runs[0] ? (
            <p className="text-muted-foreground truncate text-xs max-sm:hidden">
              {tr("reports.quality.lastRun", {
                args: [
                  l(props.build.pushedAt, { date: "lll" }),
                  branch,
                  runs[0].commitSha.slice(0, 7),
                ],
              })}
            </p>
          ) : undefined
        }
        csv={runs.map((run) => ({
          day: run.day,
          commit: run.commitSha,
          machine: run.machine,
          seconds: Math.round(run.duration * 60),
          bytes: run.packed,
        }))}
      >
        <ReportsTable
          columns={[
            tr("reports.quality.day"),
            tr("reports.build.commit"),
            tr("reports.build.machine"),
            tr("reports.build.verify"),
            tr("reports.build.total"),
          ]}
          rows={runs.map((run) => ({
            key: run.id,
            cells: [
              format.date(run.day),
              run.commitSha.slice(0, 7),
              run.machine ?? format.none,
              seconds(run.duration),
              bytes(run.packed),
            ],
          }))}
        />
      </ReportsTile>
    </ReportsGrid>
  );
};

/**
 * Past them a machine keeps its own line, in grey.
 */
const MACHINE_COLORS: readonly ReportsColor[] = ["first", "second", "third"];

export default ReportsBuild;
