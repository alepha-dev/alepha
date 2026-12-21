import type { ReportsFolios as ReportsFoliosData } from "@lore/core/schemas";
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
  BookOpen,
  ChartColumn,
  Clock,
  FilePen,
  FilePlus,
  Folder,
  Link,
  List,
} from "lucide-react";
import { useState } from "react";

export interface ReportsFoliosProps {
  folios: ReportsFoliosData;
}

/**
 * Reports "Folios" tab (#Q5980): what was written, what is linked and what to
 * tidy.
 */
const ReportsFolios = (props: ReportsFoliosProps) => {
  const { tr } = useI18n();
  const format = useReportsFormat();
  const [tidy, setTidy] = useState<keyof ReportsFoliosData["tidy"]>("stale");
  const { folios: report } = props;

  const count = (value?: number) => format.count(value);
  const row = (folio: { shortId: number; title: string }, meta?: string) => ({
    key: folio.shortId,
    reference: `F${folio.shortId}`,
    title: folio.title,
    ...(meta ? { meta } : {}),
    link: {
      route: "projectFoliosFolio",
      params: { shortId: String(folio.shortId) },
    },
  });
  const directories = report.directories.map((it) => ({
    name: it.name ?? tr("reports.folios.root"),
    folios: it.folios,
  }));
  const all = { route: "projectFolios" };

  return (
    <ReportsGrid>
      <ReportsFigureTile
        icon={BookOpen}
        title={tr("reports.folios.total")}
        figure={{ value: report.total }}
        format={count}
        footer={tr("reports.folios.unlinkedCount", {
          args: [count(report.unlinked)],
        })}
      />
      <ReportsFigureTile
        icon={FilePlus}
        title={tr("reports.folios.created")}
        metric={{ key: "foliosThisMonth" }}
        figure={report.created}
        format={count}
        footer={format.countFooter(report.created, report.period.days)}
      />
      <ReportsFigureTile
        icon={FilePen}
        title={tr("reports.folios.revised")}
        figure={report.revised}
        format={count}
        footer={format.countFooter(report.revised, report.period.days)}
      />
      <ReportsFigureTile
        icon={Clock}
        title={tr("reports.folios.stale")}
        figure={{ value: report.stale.count }}
        format={count}
        footer={tr("reports.folios.stale.footer", {
          args: [String(report.stale.days)],
        })}
      />
      <ReportsSeriesTile
        icon={ChartColumn}
        title={tr("reports.folios.createdAndRevised")}
        period={report.period}
        series={[
          {
            key: "created",
            label: tr("reports.folios.created"),
            color: "first",
            points: report.created.series ?? [],
          },
          {
            key: "revised",
            label: tr("reports.folios.revised"),
            color: "second",
            points: report.revised.series ?? [],
          },
        ]}
      />
      <ReportsTile
        icon={Folder}
        title={tr("reports.folios.byDirectory")}
        metric={{ key: "foliosByDirectory" }}
        size="half"
        csv={directories.map((it) => ({
          directory: it.name,
          folios: it.folios,
        }))}
      >
        <ReportsRanking
          columns={[{ label: tr("reports.folios.total") }]}
          rows={directories.map((it) => ({
            key: it.name,
            label: it.name,
            weight: it.folios,
            values: [count(it.folios)],
            link: all,
          }))}
        />
      </ReportsTile>
      <ReportsTile
        icon={Link}
        title={tr("reports.folios.linked")}
        size="half"
        csv={report.linked.map((it) => ({
          folio: it.shortId,
          title: it.title,
          links: it.links,
        }))}
      >
        <ReportsRows
          rows={report.linked.map((it) =>
            row(
              it,
              it.links === 1
                ? tr("reports.folios.links.one")
                : tr("reports.folios.links", { args: [count(it.links)] }),
            ),
          )}
          empty={tr("reports.folios.linked.none")}
          all={all}
        />
      </ReportsTile>
      <ReportsTile
        icon={List}
        title={tr("reports.folios.tidy")}
        size="half"
        csv={
          tidy === "stale"
            ? report.tidy.stale.map((it) => ({
                folio: it.shortId,
                title: it.title,
                days: Math.round(it.days),
              }))
            : report.tidy.unlinked.map((it) => ({
                folio: it.shortId,
                title: it.title,
              }))
        }
        control={
          <ReportsSwitch
            label={tr("reports.folios.tidy")}
            value={tidy}
            onChange={setTidy}
            options={[
              { value: "stale", label: tr("reports.folios.stale") },
              { value: "unlinked", label: tr("reports.folios.unlinked") },
            ]}
          />
        }
      >
        <ReportsRows
          rows={
            tidy === "stale"
              ? report.tidy.stale.map((it) =>
                  row(it, format.duration(it.days * 1440)),
                )
              : report.tidy.unlinked.map((it) => row(it))
          }
          empty={tr("reports.folios.tidy.none")}
          all={all}
        />
      </ReportsTile>
    </ReportsGrid>
  );
};

export default ReportsFolios;
