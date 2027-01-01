import { type Infer, z } from "alepha";

/**
 * What a verification step is, the same in every project: the steps of
 * several apps, or of several projects, add up under one name.
 */
export const verifyPhaseSchema = z.enum([
  "lint",
  "check",
  "typecheck",
  "test",
  "migrations",
  "build",
  "e2e",
]);

export type VerifyPhase = Infer<typeof verifyPhaseSchema>;

export const verifyReportStepSchema = z.object({
  name: z.string(),
  /**
   * Absent for a step that fits none, and for a second build of an app: each
   * keeps its own name.
   */
  phase: verifyPhaseSchema.optional(),
  durationMs: z.integer().min(0),
});

export type VerifyReportStep = Infer<typeof verifyReportStepSchema>;

/**
 * The sizes of one build of one app, in bytes. A figure the build does not
 * have is absent, never 0.
 */
export const verifyReportAppSchema = z.object({
  /**
   * Its folder in the workspace (`apps/web`), or its package name when the
   * command ran in the app itself.
   */
  app: z.string(),
  /**
   * The step that built it, when the run had already built this app: a second
   * runtime, say. Absent on the app's main build.
   */
  build: z.string().optional(),
  /**
   * The `.js` files of the public folder, each gzipped at level 9, added up.
   */
  clientJs: z.integer().min(0).optional(),
  clientCss: z.integer().min(0).optional(),
  /**
   * How many `.js` files the public folder has.
   */
  clientChunks: z.integer().min(0).optional(),
  /**
   * The `.js` files outside the public folder, uncompressed. Of the first
   * slice only when the build has several runtimes.
   */
  server: z.integer().min(0).optional(),
  /**
   * The archive `alepha pack` makes of it.
   */
  packed: z.integer().min(0).optional(),
  /**
   * The packages its `sbom.cdx.json` lists.
   */
  dependencies: z.integer().min(0).optional(),
});

export type VerifyReportApp = Infer<typeof verifyReportAppSchema>;

/**
 * What `alepha verify --report` writes.
 */
export const verifyReportSchema = z.object({
  version: z.literal(1),
  /**
   * Every step passed. Anything else is a part of a run, not a measure.
   */
  complete: z.boolean(),
  startedAt: z.string(),
  /**
   * The whole run as the clock saw it, not the sum of its steps: some run at
   * the same time. Reading the sizes is taken off.
   */
  durationMs: z.integer().min(0),
  steps: z.array(verifyReportStepSchema),
  apps: z.array(verifyReportAppSchema),
});

export type VerifyReport = Infer<typeof verifyReportSchema>;
