import { Button, useToast } from "@alepha/ui";
import type { Infer } from "alepha";
import { useInject, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useRouter } from "alepha/react/router";
import { Copy } from "lucide-react";

import {
  REPORTS_SUMMARY_GROUPS,
  type ReportsSummaryGroup,
  type ReportsSummaryLine,
  type reportsSummarySchema,
} from "../../../../../api/schemas/reportsSummarySchema.ts";
import type { ReportsUrl } from "../../../../../api/schemas/reportsUrlSchema.ts";
import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";
import type { I18n } from "../../../services/I18n.ts";
import { ReportsSummaryMarkdown } from "../../../services/ReportsSummaryMarkdown.ts";
import ReportsDefinition from "./ReportsDefinition.tsx";
import { ReportsKpiCell } from "./ReportsKpiRow.tsx";

export interface ReportsSummaryProps {
  summary: Infer<typeof reportsSummarySchema>;
  /**
   * The bar's page query: a line's link keeps the same filters.
   */
  url: ReportsUrl;
  /**
   * The routes of the tabs this project has.
   */
  tabs: string[];
}

/**
 * Reports "Summary" tab (#Q2999): each enabled capability's period against the
 * previous one, and a link into the tab that explains it. Its figures are
 * grouped by what they measure (#Q5175): Work, Feedback, Operations,
 * Knowledge, Quality.
 */
const ReportsSummary = (props: ReportsSummaryProps) => {
  const { tr } = useI18n<I18n, "en">();
  const router = useRouter();
  const toast = useToast();
  const [project] = useStore(currentProjectAtom);
  const markdown = useInject(ReportsSummaryMarkdown);

  const format = (line: ReportsSummaryLine, value: number) => {
    if (line.format === "percent") {
      return `${Math.round(value * 10) / 10}%`;
    }
    if (line.format === "hours") {
      return value >= 48
        ? `${Math.round(value / 24)}d`
        : `${Math.round(value)}h`;
    }
    return String(Math.round(value));
  };
  const label = (key: string) => tr(`reports.summary.line.${key}`);
  // A group is titled for what it measures (#Q5175), never by the capability
  // that computes it. Written out rather than built from the key (#Q4202):
  // the record makes a new group a type error here, and the i18n check sees
  // every key.
  const groupTitles: Record<ReportsSummaryGroup, string> = {
    work: tr("reports.summary.group.work"),
    feedback: tr("reports.summary.group.feedback"),
    operations: tr("reports.summary.group.operations"),
    knowledge: tr("reports.summary.group.knowledge"),
    quality: tr("reports.summary.group.quality"),
  };
  const groupDefinitions: Record<ReportsSummaryGroup, string> = {
    work: tr("reports.summary.group.work.definition"),
    feedback: tr("reports.summary.group.feedback.definition"),
    operations: tr("reports.summary.group.operations.definition"),
    knowledge: tr("reports.summary.group.knowledge.definition"),
    quality: tr("reports.summary.group.quality.definition"),
  };

  const copy = async () => {
    await navigator.clipboard.writeText(
      markdown.render(project?.title ?? "", props.summary.lines, {
        group: (group) => groupTitles[group],
        line: label,
        format,
      }),
    );
    toast.success(tr("reports.summary.copied"));
  };

  const groups = REPORTS_SUMMARY_GROUPS.map((group) => ({
    group,
    lines: props.summary.lines.filter((line) => line.group === group),
  })).filter((it) => it.lines.length > 0);

  if (props.summary.lines.length === 0) {
    return (
      <p className="text-muted-foreground py-6 text-center text-sm">
        {tr("reports.summary.empty")}
      </p>
    );
  }

  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <span className="text-muted-foreground flex items-center gap-1.5 text-xs">
          {tr("reports.summary.period")}
          <ReportsDefinition text={tr("reports.summary.definition")} />
        </span>
        <Button type="button" variant="outlined" size="sm" onClick={copy}>
          <Copy className="size-3.5" />
          {tr("reports.summary.copy")}
        </Button>
      </div>
      {/*
       * Groups share a row (#Q5175): each grows from a width made for its
       * figures, in proportion to their count, so Delivery and Feedback sit
       * side by side on a wide screen and a one-figure group is a small box
       * beside the others. A group alone on its row stops at a width its
       * figures can use. A phone stacks them.
       */}
      <div
        className="flex flex-wrap gap-4"
        data-testid="reports-summary-groups"
      >
        {groups.map(({ group, lines }) => (
          <section
            key={group}
            className="border-border flex min-w-0 flex-col gap-3 rounded-lg border p-4"
            style={{
              flex: `${lines.length} 1 ${lines.length * 8}rem`,
              maxWidth: `${Math.max(lines.length, 2) * 18}rem`,
            }}
            data-testid={`reports-summary-group-${group}`}
          >
            <div className="flex items-center gap-1.5">
              <h3 className="text-muted-foreground text-sm font-semibold">
                {groupTitles[group]}
              </h3>
              <ReportsDefinition text={groupDefinitions[group]} />
            </div>
            <div className="grid grid-cols-[repeat(auto-fit,minmax(7rem,1fr))] gap-x-6 gap-y-4">
              {lines.map((line) => (
                <ReportsKpiCell
                  key={line.key}
                  kpi={{
                    label: label(line.key),
                    definition: tr(
                      `reports.summary.line.${line.key}.definition`,
                    ),
                    value: format(line, line.value),
                    href:
                      line.tab && props.tabs.includes(line.tab)
                        ? router.path(line.tab, { query: props.url })
                        : undefined,
                    delta:
                      line.previous === undefined
                        ? undefined
                        : {
                            current: line.value,
                            previous: line.previous,
                            upIsGood: line.upIsGood,
                            format: (difference: number) =>
                              format(line, difference),
                          },
                  }}
                />
              ))}
            </div>
          </section>
        ))}
      </div>
    </>
  );
};

export default ReportsSummary;
