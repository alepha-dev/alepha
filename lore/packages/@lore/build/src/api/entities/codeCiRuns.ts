import { projects } from "@lore/core/schemas";
import { type Infer, z } from "alepha";
import { users } from "alepha/api/users";
import { $entity, db } from "alepha/orm";

import { ciPipelineJobSchema } from "../schemas/ciPipelineJobSchema.ts";
import { ciPipelineSlugSchema } from "../schemas/ciPipelineSlugSchema.ts";
import { CI_RUN_EVENTS, CI_RUN_STATUSES } from "../schemas/ciRunValues.ts";
import { codeCiPipelines } from "./codeCiPipelines.ts";
import { codeRepositories } from "./codeRepositories.ts";

/**
 * One execution of a Lore CI pipeline (#E231, #Q5507). Snapshots the
 * pipeline's job definitions at creation so later edits never corrupt
 * in-flight runs; `pipelineId` uses `onDelete: "set null"` so run history
 * survives pipeline deletion.
 */
export const codeCiRuns = $entity({
  name: "code_ci_runs",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    createdAt: db.createdAt(),
    updatedAt: db.updatedAt(),
    projectId: db.ref(z.integer(), () => projects.cols.id, {
      onDelete: "cascade",
    }),
    repositoryId: db.ref(z.integer(), () => codeRepositories.cols.id, {
      onDelete: "cascade",
    }),
    pipelineId: db.ref(z.uuid().optional(), () => codeCiPipelines.cols.id, {
      onDelete: "set null",
    }),
    runNumber: z.integer().min(1),
    rerunOfRunId: z.uuid().optional(),
    pipelineSlug: ciPipelineSlugSchema,
    pipelineName: z.string().min(1).max(120),
    event: z.enum(CI_RUN_EVENTS).meta({ mode: "text" }),
    ref: z.string().min(1).max(255),
    sha: z.string().regex(/^[0-9a-f]{40}$/),
    pullRequestNumber: z.integer().min(1).optional(),
    parentJobId: z.uuid().optional(),
    // The agent job that asked for the run (#E266): what its session shows.
    // `parentJobId` says more, that the run takes that job's slot and stops
    // with it, and a dispatched run does neither.
    startedByJobId: z.uuid().optional(),
    inputs: z.record(z.string(), z.union([z.string(), z.boolean()])).optional(),
    snapshot: z.record(z.string(), ciPipelineJobSchema),
    status: db.default(
      z.enum(CI_RUN_STATUSES).meta({ mode: "text" }),
      "queued",
    ),
    startedAt: z.string().optional(),
    endedAt: z.string().optional(),
    triggeredBy: db.ref(z.uuid().optional(), () => users.cols.id, {
      onDelete: "set null",
    }),
  }),
  indexes: [
    { columns: ["repositoryId", "runNumber"], unique: true },
    { columns: ["repositoryId", "createdAt"] },
    { columns: ["projectId", "status"] },
    { columns: ["repositoryId", "pipelineSlug", "sha"] },
    { columns: ["startedByJobId"] },
  ],
});

export type CodeCiRunRow = Infer<typeof codeCiRuns.schema>;
