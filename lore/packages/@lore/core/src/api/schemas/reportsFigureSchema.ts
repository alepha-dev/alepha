import { type Infer, z } from "alepha";

/**
 * One point of a report's time axis. No `value` is a bucket with nothing to
 * measure (no quest finished that day, so no median), which is not a zero.
 */
export const reportsPointSchema = z.object({
  /**
   * The first UTC day of the bucket, `YYYY-MM-DD`.
   */
  date: z.text(),
  value: z.number().optional(),
});

export type ReportsPoint = Infer<typeof reportsPointSchema>;

/**
 * One figure of the Reports kit (#Q5972): what the period measured, what the
 * one right before it did, and its line. Durations travel in minutes.
 */
export const reportsFigureSchema = z.object({
  /**
   * Absent when the period measured nothing.
   */
  value: z.number().optional(),
  /**
   * Absent without a comparison, and when the previous period measured nothing.
   */
  previous: z.number().optional(),
  series: z.array(reportsPointSchema).optional(),
  /**
   * The previous period's line, laid on this one's dates.
   */
  before: z.array(reportsPointSchema).optional(),
});

export type ReportsFigure = Infer<typeof reportsFigureSchema>;

/**
 * The bounds a report answered for, resolved: a client draws its dates from
 * these rather than from the query it sent.
 */
export const reportsPeriodSchema = z.object({
  from: z.text(),
  to: z.text(),
  grain: z.enum(["day", "week", "month"]),
  /**
   * How many days the period covers, for "in the 30 days before".
   */
  days: z.integer(),
});

export type ReportsPeriodResource = Infer<typeof reportsPeriodSchema>;
