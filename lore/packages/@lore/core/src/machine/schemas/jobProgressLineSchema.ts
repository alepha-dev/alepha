import { type Infer, z } from "alepha";

/**
 * One line of a job's progress file: what a command the agent started says
 * of itself while it runs (`alepha verify` its steps, Vitest its tests).
 *
 * Whatever runs in the job can write to that file, so every field is bounded
 * and one the schema does not name is dropped. Bay forwards the lines that
 * parse, whole, in the job's stdout as `{"type": "bay_progress", ...}`; Lore
 * reads them there.
 */
const run = {
  v: z.literal(1),
  run: z.string().min(1).max(64),
  /** The step of another run this one belongs to, `<run>:<step index>`. */
  parent: z.string().max(80).optional(),
};
const count = () => z.number().int().min(0).max(10_000_000);
const milliseconds = () => z.number().min(0).max(1_000_000_000);
const folder = () => z.string().max(500);

export const jobProgressStepSchema = z.object({
  name: z.string().max(120),
  state: z.enum(["pending", "running", "passed", "failed"]),
  ms: milliseconds().optional(),
  exitCode: z.number().int().optional(),
});

/**
 * Every step of a command. It replaces the run's previous one.
 */
export const jobProgressStepsSchema = z.object({
  ...run,
  kind: z.literal("steps"),
  state: z.enum(["running", "passed", "failed"]),
  command: z.string().max(300),
  /** The command's folder inside its repository, empty at the root. */
  folder: folder(),
  steps: z.array(jobProgressStepSchema).max(60),
});

/**
 * The last lines a step printed.
 */
export const jobProgressOutputSchema = z.object({
  ...run,
  kind: z.literal("output"),
  step: z.number().int().min(0).max(59),
  lines: z.array(z.string().max(160)).max(6),
});

/**
 * How far a test run is. It replaces the run's previous one.
 */
export const jobProgressTestsSchema = z.object({
  ...run,
  kind: z.literal("tests"),
  state: z.enum(["running", "passed", "failed"]),
  folder: folder(),
  /** The slice of the spec files this run is, `<index>/<count>`. */
  shard: z
    .string()
    .regex(/^\d{1,4}\/\d{1,4}$/)
    .optional(),
  files: count(),
  filesDone: count(),
  filesFailed: count(),
  passed: count(),
  failed: count(),
  skipped: count(),
});

/**
 * One failing test, or a spec file that could not be loaded (no `name`).
 */
export const jobProgressFailureSchema = z.object({
  ...run,
  kind: z.literal("failure"),
  name: z.string().max(300),
  project: z.string().max(100).optional(),
  file: z.string().max(300),
  line: count().optional(),
  message: z.string().max(1_000),
});

export const jobProgressLineSchema = z.union([
  jobProgressStepsSchema,
  jobProgressOutputSchema,
  jobProgressTestsSchema,
  jobProgressFailureSchema,
]);

export type JobProgressStep = Infer<typeof jobProgressStepSchema>;
export type JobProgressSteps = Infer<typeof jobProgressStepsSchema>;
export type JobProgressTests = Infer<typeof jobProgressTestsSchema>;
export type JobProgressFailure = Infer<typeof jobProgressFailureSchema>;
export type JobProgressLine = Infer<typeof jobProgressLineSchema>;

/**
 * The `type` of a progress line in a job's stdout.
 */
export const JOB_PROGRESS_TYPE = "bay_progress";
