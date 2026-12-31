import { z } from "alepha";

import { hostJobResourceSchema } from "../../api/schemas/hostJobResourceSchema.ts";
import { HOST_JOB_STATUSES } from "../../api/schemas/hostJobValues.ts";
import { projectParamsSchema } from "./projectParamsSchema.ts";

// -----------------------------------------------------------------------------
// job_list
// -----------------------------------------------------------------------------

export const jobListParamsSchema = projectParamsSchema.extend({
  status: z
    .enum(HOST_JOB_STATUSES)
    .optional()
    .describe("Only the jobs in this status."),
  limit: z
    .integer()
    .min(1)
    .max(500)
    .optional()
    .describe("How many jobs, newest first. Defaults to 50."),
});

export const jobListResultSchema = z.object({
  // Neither the prompt nor the reply (#Q5889): job_get reads them.
  jobs: z.array(hostJobResourceSchema.omit({ input: true, result: true })),
  frozenAt: z
    .string()
    .optional()
    .describe(
      "Since when the project's jobs are frozen (job_freeze); absent when they are not.",
    ),
});

// -----------------------------------------------------------------------------
// job_get, job_cancel
// -----------------------------------------------------------------------------

export const jobIdParamsSchema = z.object({
  id: z.uuid().describe("The job's id, from job_list."),
});

export const jobGetParamsSchema = jobIdParamsSchema.extend({
  log: z
    .boolean()
    .optional()
    .describe(
      "Also return the job's log, both streams, as far as it has run. Large logs are returned in bounded chunks: when `more` is true, call again with `after_stdout` and `after_stderr` from `next`.",
    ),
  after_stdout: z
    .integer()
    .min(0)
    .optional()
    .describe(
      "Byte offset in stdout to resume from when paging a large log (from the previous `next.stdout`). Implies `log: true` when `log` is omitted.",
    ),
  after_stderr: z
    .integer()
    .min(0)
    .optional()
    .describe(
      "Byte offset in stderr to resume from when paging a large log (from the previous `next.stderr`). Implies `log: true` when `log` is omitted.",
    ),
});

export const jobGetResultSchema = hostJobResourceSchema.extend({
  stdout: z.string().optional(),
  stderr: z.string().optional(),
  next: z
    .object({
      stdout: z.integer().min(0),
      stderr: z.integer().min(0),
    })
    .optional()
    .describe(
      "Byte offsets past the returned log chunk: pass as `after_stdout` and `after_stderr` on the next `job_get` call when `more` is true.",
    ),
  more: z
    .boolean()
    .optional()
    .describe(
      "True when unread log bytes remain past `next` because the chunk hit the MCP response cap.",
    ),
});

// -----------------------------------------------------------------------------
// job_poke
// -----------------------------------------------------------------------------

export const jobPokeParamsSchema = jobIdParamsSchema.extend({
  message: z
    .string()
    .max(8000)
    .optional()
    .describe(
      "What to tell the agent. Omitted, the Wake up preset: check that your background watchers are alive, read the state directly instead of waiting, then carry on or finish.",
    ),
});

// -----------------------------------------------------------------------------
// job_move
// -----------------------------------------------------------------------------

export const jobMoveParamsSchema = jobIdParamsSchema.extend({
  machine: z
    .string()
    .min(1)
    .describe(
      "The machine to move it to, by slug or id: one of the job's project, its own or lent to it, that runs jobs.",
    ),
});

// -----------------------------------------------------------------------------
// job_landing_now
// -----------------------------------------------------------------------------

export const jobLandingNowParamsSchema = projectParamsSchema;

export const jobLandingNowResultSchema = z.object({
  outcome: z
    .enum(["landing"])
    .describe(
      "What Lore did: `landing`, the landing job started or queued behind a running one.",
    ),
  jobId: z
    .string()
    .optional()
    .describe("The landing job, when one started: job_get follows it."),
});

// -----------------------------------------------------------------------------
// job_freeze, job_unfreeze
// -----------------------------------------------------------------------------

export const jobProjectParamsSchema = projectParamsSchema;

export const jobFreezeResultSchema = z.object({
  frozenAt: z
    .string()
    .optional()
    .describe("Since when the jobs are frozen; absent once unfrozen."),
  cancelled: z
    .integer()
    .describe(
      "How many waiting jobs the freeze cancelled, queued or not picked up by their machine.",
    ),
});
