import { type Infer, z } from "alepha";

import { capabilityKeySchema } from "./capabilityKeySchema.ts";

/**
 * What a Summary line measures, in the order the tab draws them (#Q5175):
 * named for the reader, never after the capability that computes it.
 */
export const REPORTS_SUMMARY_GROUPS = [
  "work",
  "feedback",
  "operations",
  "knowledge",
  "quality",
] as const;

export const reportsSummaryGroupSchema = z.enum(REPORTS_SUMMARY_GROUPS);

export type ReportsSummaryGroup = Infer<typeof reportsSummaryGroupSchema>;

/**
 * One line of the Reports Summary tab (#Q2999): a module's figure for the
 * period, beside the period before it.
 */
export const reportsSummaryLineSchema = z.object({
  /**
   * Stable, and the label's key: `reports.summary.line.<key>`.
   */
  key: z.text(),
  capability: capabilityKeySchema,
  /**
   * The group the tab draws it in, and titles with
   * `reports.summary.group.<group>` (#Q5175).
   */
  group: reportsSummaryGroupSchema,
  value: z.number(),
  /**
   * The previous period's figure. Absent for a figure with no past to read
   * (open errors today), and when the period has no start.
   */
  previous: z.number().optional(),
  format: z.enum(["count", "hours", "percent"]),
  /**
   * Which way is good news. Absent for a neutral figure.
   */
  upIsGood: z.boolean().optional(),
  /**
   * The Reports tab this line links to, when the project has it.
   */
  tab: z.text().optional(),
});

export const reportsSummarySchema = z.object({
  lines: z.array(reportsSummaryLineSchema),
});

export type ReportsSummaryLine = Infer<typeof reportsSummaryLineSchema>;
