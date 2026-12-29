import { type Infer, z } from "alepha";

/**
 * How a run, a step or a test run stands. `stopped` is one whose end was
 * never seen: its command or its job ended first.
 */
export const traceRunStateSchema = z.enum([
  "pending",
  "running",
  "passed",
  "failed",
  "stopped",
]);

/**
 * One failing test, as a test run said it when it failed.
 */
export const traceRunFailureSchema = z.object({
  name: z.text({ maxLength: 300 }).optional(),
  project: z.text({ maxLength: 100 }).optional(),
  file: z.text({ maxLength: 500 }),
  line: z.integer().min(0).optional(),
  message: z.text({ maxLength: 600 }).optional(),
});

/**
 * One Vitest process: a whole run, or one shard of it.
 */
export const traceRunShardSchema = z.object({
  run: z.text({ maxLength: 64 }),
  folder: z.text({ maxLength: 500 }).optional(),
  /**
   * `<index>/<count>` when the run is a slice of the spec files.
   */
  shard: z.text({ maxLength: 12 }).optional(),
  state: traceRunStateSchema,
  startedAt: z.datetime(),
  ms: z.integer().min(0).optional(),
  files: z.integer().min(0),
  filesDone: z.integer().min(0),
  filesFailed: z.integer().min(0),
  passed: z.integer().min(0),
  failed: z.integer().min(0),
  skipped: z.integer().min(0),
});

/**
 * The test runs shown as one: the shards of a suite share it.
 */
export const traceRunTestsSchema = z.object({
  shards: z.array(traceRunShardSchema).max(40),
  failures: z.array(traceRunFailureSchema).max(20),
});

export const traceRunStepSchema = z.object({
  name: z.text({ maxLength: 120 }),
  state: traceRunStateSchema,
  startedAt: z.datetime().optional(),
  ms: z.integer().min(0).optional(),
  /**
   * How long the step took in the project's earlier runs.
   */
  usualMs: z.integer().min(0).optional(),
  exitCode: z.integer().optional(),
  /**
   * The last lines it printed.
   */
  output: z.array(z.text({ maxLength: 160 })).optional(),
  tests: traceRunTestsSchema.optional(),
});

/**
 * One command that says its steps (`alepha verify`).
 */
export const traceRunCheckSchema = z.object({
  run: z.text({ maxLength: 64 }),
  command: z.text({ maxLength: 300 }),
  folder: z.text({ maxLength: 500 }).optional(),
  state: traceRunStateSchema,
  startedAt: z.datetime(),
  ms: z.integer().min(0).optional(),
  usualMs: z.integer().min(0).optional(),
  steps: z.array(traceRunStepSchema).max(80),
});

/**
 * What a command said of itself while it ran (#E265, #Q6543), read from the
 * progress lines Bay writes in the job's log: the steps of the checks it
 * started, and the tests it ran outside them.
 */
export const traceRunSchema = z.object({
  checks: z.array(traceRunCheckSchema).max(10).optional(),
  tests: traceRunTestsSchema.optional(),
});

export type TraceRunState = Infer<typeof traceRunStateSchema>;
export type TraceRunFailure = Infer<typeof traceRunFailureSchema>;
export type TraceRunShard = Infer<typeof traceRunShardSchema>;
export type TraceRunTests = Infer<typeof traceRunTestsSchema>;
export type TraceRunStep = Infer<typeof traceRunStepSchema>;
export type TraceRunCheck = Infer<typeof traceRunCheckSchema>;
export type TraceRun = Infer<typeof traceRunSchema>;
