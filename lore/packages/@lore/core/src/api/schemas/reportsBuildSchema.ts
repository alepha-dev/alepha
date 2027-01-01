import { type Infer, z } from "alepha";

import {
  reportsFigureSchema,
  reportsPeriodSchema,
  reportsPointSchema,
} from "./reportsFigureSchema.ts";

/**
 * The phases Reports draws, as `alepha verify --report` names them. A step
 * with another phase, or none, counts in the whole verify only.
 */
export const REPORTS_BUILD_PHASES = [
  "lint",
  "check",
  "typecheck",
  "test",
  "migrations",
  "build",
  "e2e",
] as const;

/**
 * The sizes of one app's main build, in bytes, and its two counts.
 */
export const reportsBuildSizesSchema = z.object({
  clientJs: reportsFigureSchema,
  clientCss: reportsFigureSchema,
  server: reportsFigureSchema,
  packed: reportsFigureSchema,
  clientChunks: reportsFigureSchema,
  dependencies: reportsFigureSchema,
});

export type ReportsBuildSizes = Infer<typeof reportsBuildSizesSchema>;

/**
 * One phase: its steps added up. Some run at the same time, so the phases do
 * not add up to the whole verify.
 */
export const reportsBuildPhaseSchema = z.object({
  phase: z.enum(REPORTS_BUILD_PHASES),
  /**
   * On the machine of the latest run, as the whole verify's.
   */
  duration: reportsFigureSchema,
  /**
   * A line per machine: two machines' durations do not compare.
   */
  lines: z.array(
    z.object({
      machine: z.text().optional(),
      points: z.array(reportsPointSchema),
    }),
  ),
});

export type ReportsBuildPhase = Infer<typeof reportsBuildPhaseSchema>;

export const reportsBuildRunSchema = z.object({
  id: z.uuid(),
  day: z.text(),
  commitSha: z.text(),
  machine: z.text().optional(),
  /**
   * The whole verify, in minutes.
   */
  duration: z.number(),
  /**
   * The packed artifacts of every app, added up.
   */
  packed: z.integer().optional(),
});

export type ReportsBuildRun = Infer<typeof reportsBuildRunSchema>;

/**
 * The Reports Build tab (#Q6818): one branch's build reports over a period.
 */
export const reportsBuildSchema = z.object({
  period: reportsPeriodSchema,
  branches: z.array(z.text()),
  /**
   * The branch read. Absent when the project never had a report.
   */
  branch: z.text().optional(),
  /**
   * The apps with sizes on the branch, over the period and the one before.
   */
  apps: z.array(z.text()),
  app: z.text().optional(),
  /**
   * When the newest report of the period was pushed.
   */
  pushedAt: z.text().optional(),
  /**
   * The machine of the newest run, which `verify` and the phases' durations
   * are read on.
   */
  machine: z.text().optional(),
  /**
   * Absent when no app of the branch has sizes.
   */
  sizes: reportsBuildSizesSchema.optional(),
  /**
   * The whole verify, in minutes.
   */
  verify: reportsFigureSchema,
  /**
   * Longest first.
   */
  phases: z.array(reportsBuildPhaseSchema),
  /**
   * Of every app, as the runs' `packed`.
   */
  packed: reportsFigureSchema,
  /**
   * Newest first.
   */
  runs: z.array(reportsBuildRunSchema),
});

export type ReportsBuild = Infer<typeof reportsBuildSchema>;
