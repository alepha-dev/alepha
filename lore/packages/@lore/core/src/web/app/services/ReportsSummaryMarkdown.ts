import {
  REPORTS_SUMMARY_GROUPS,
  type ReportsSummaryGroup,
  type ReportsSummaryLine,
} from "../../../api/schemas/reportsSummarySchema.ts";

/**
 * The Summary tab as a status update (#Q2999): the same figures, in Markdown,
 * for a stand-up thread or a folio. Grouped and titled as the tab draws them
 * (#Q5175), in the same order.
 */
export class ReportsSummaryMarkdown {
  render(
    title: string,
    lines: readonly ReportsSummaryLine[],
    labels: {
      group: (group: ReportsSummaryGroup) => string;
      line: (key: string) => string;
      format: (line: ReportsSummaryLine, value: number) => string;
    },
  ): string {
    const out = [`## ${title}`];
    for (const group of REPORTS_SUMMARY_GROUPS) {
      const of = lines.filter((line) => line.group === group);
      if (of.length === 0) continue;
      out.push(
        "",
        `### ${labels.group(group)}`,
        "",
        ...of.map((line) => {
          const value = labels.format(line, line.value);
          const before =
            line.previous === undefined
              ? ""
              : ` (was ${labels.format(line, line.previous)})`;
          return `- ${labels.line(line.key)}: ${value}${before}`;
        }),
      );
    }
    return out.join("\n");
  }
}
