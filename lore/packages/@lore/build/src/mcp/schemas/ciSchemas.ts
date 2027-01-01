import { z } from "alepha";

import { ciPipelineCreateSchema } from "../../api/schemas/ciPipelineCreateSchema.ts";
import { ciPipelineUpdateSchema } from "../../api/schemas/ciPipelineUpdateSchema.ts";
import {
  CI_RUN_EVENTS,
  CI_RUN_STATUSES,
} from "../../api/schemas/ciRunValues.ts";

const projectRef = {
  project: z.integer().optional().describe("Project ID"),
  project_name: z.text().optional().describe("Project slug or name"),
};

export const ciPipelineListParamsSchema = z.object({
  ...projectRef,
});

const pipelineTriggers =
  "What starts it, any of: `push` ({ branches?, paths? }), `tag` ({ tags? }), `pull_request` ({}, what a job's ci_run needs), `dispatch` ({ inputs? }) and `schedule` ({ cron, skipUnchanged? }: five fields in UTC, on the default branch; with skipUnchanged, only when it has a new commit).";
const pipelineJobs =
  "The jobs by key, each with its `steps` ({ name, run }) and, when wanted, `needs`, `env`, `secrets` (names only), `cache`, `services`, `timeoutMinutes`, `machine`, `docker` and `exclusive` (every write slot of the `machine` it names, one such job at a time).";

export const ciPipelineCreateParamsSchema = z.object({
  ...projectRef,
  pipeline: ciPipelineCreateSchema.shape.slug.describe(
    "The new pipeline's slug, unique in the repository",
  ),
  name: ciPipelineCreateSchema.shape.name.describe("Its display name"),
  enabled: ciPipelineCreateSchema.shape.enabled.describe(
    "Whether its triggers start it (default true)",
  ),
  triggers: ciPipelineCreateSchema.shape.triggers.describe(pipelineTriggers),
  jobs: ciPipelineCreateSchema.shape.jobs.describe(pipelineJobs),
});

export const ciPipelineUpdateParamsSchema = z.object({
  ...projectRef,
  pipeline: z.text().describe("Slug of the pipeline to change"),
  name: ciPipelineUpdateSchema.shape.name.describe("Its new display name"),
  enabled: ciPipelineUpdateSchema.shape.enabled.describe(
    "Turn its triggers on or off",
  ),
  triggers: ciPipelineUpdateSchema.shape.triggers.describe(
    `Replaces every trigger: send those to keep too. ${pipelineTriggers}`,
  ),
  jobs: ciPipelineUpdateSchema.shape.jobs.describe(
    `Replaces every job: send those to keep too. ${pipelineJobs}`,
  ),
});

export const ciRunListParamsSchema = z.object({
  ...projectRef,
  pipeline: z.text().optional().describe("Filter by pipeline slug"),
  ref: z.text().optional().describe("Filter by branch or tag ref"),
  event: z.enum(CI_RUN_EVENTS).optional().describe("Filter by trigger event"),
  status: z.enum(CI_RUN_STATUSES).optional().describe("Filter by run status"),
  limit: z
    .integer()
    .min(1)
    .max(100)
    .optional()
    .describe("Maximum number of runs to return (default 20)"),
});

export const ciRunGetParamsSchema = z.object({
  ...projectRef,
  run: z.text().describe("Run UUID or #runNumber (e.g. '42' or '#42')"),
});

export const ciJobLogsParamsSchema = z.object({
  ...projectRef,
  job: z.uuid().describe("CI job UUID"),
  step: z
    .text()
    .optional()
    .describe("Optional step name or 0-based step index to filter output"),
  tail: z
    .integer()
    .min(1)
    .max(5000)
    .optional()
    .describe("Return only the last N lines of output"),
});

export const ciRunParamsSchema = z.object({
  ...projectRef,
  pipeline: z
    .text()
    .describe("Enabled pipeline slug declaring a pull_request trigger"),
  ref: z
    .text()
    .describe("Pushed non-default branch name owned by the calling job"),
  sha: z.text().optional().describe("Optional commit SHA to verify"),
  waitSeconds: z
    .integer()
    .min(0)
    .max(30)
    .optional()
    .describe(
      "Optional bounded wait (0-30s) before returning current run state; poll with ci_run_get if still running",
    ),
});

export const ciDispatchParamsSchema = z.object({
  ...projectRef,
  pipeline: z.text().describe("Enabled pipeline slug with a dispatch trigger"),
  ref: z
    .text()
    .optional()
    .describe("Branch or tag ref (defaults to repository default branch)"),
  inputs: z
    .record(z.text(), z.union([z.text(), z.boolean()]))
    .optional()
    .describe("Typed dispatch inputs matching the pipeline definition"),
});

export const ciCancelParamsSchema = z.object({
  ...projectRef,
  run: z.text().describe("Run UUID or #runNumber to cancel"),
});

export const ciRerunParamsSchema = z.object({
  ...projectRef,
  run: z.text().describe("Run UUID or #runNumber to rerun"),
  failed: z
    .boolean()
    .optional()
    .describe(
      "When true, copy succeeded jobs intact and rerun only failed jobs",
    ),
});
