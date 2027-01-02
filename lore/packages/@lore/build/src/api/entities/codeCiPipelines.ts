import { projects } from "@lore/core/schemas";
import { type Infer, z } from "alepha";
import { users } from "alepha/api/users";
import { $entity, db } from "alepha/orm";

import { ciPipelineJobSchema } from "../schemas/ciPipelineJobSchema.ts";
import { ciPipelineSlugSchema } from "../schemas/ciPipelineSlugSchema.ts";
import { ciPipelineTriggersSchema } from "../schemas/ciPipelineTriggersSchema.ts";
import { codeRepositories } from "./codeRepositories.ts";

/**
 * A DB-defined Lore CI pipeline belonging to a Lore Git repository
 * (#E231, #Q5506). Stored in Lore's database rather than in Git so PR
 * branches and agent jobs cannot tamper with pipeline definitions.
 */
export const codeCiPipelines = $entity({
  name: "code_ci_pipelines",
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
    slug: ciPipelineSlugSchema,
    name: z.string().min(1).max(120),
    enabled: db.default(z.boolean(), true),
    triggers: ciPipelineTriggersSchema,
    jobs: z.record(z.string(), ciPipelineJobSchema),
    // The keys of `jobs` as they were written, which `jsonb` does not keep
    // (`CiJobOrder`). None on a pipeline last saved before it.
    jobOrder: z.array(z.string()).optional(),
    // When its `schedule` trigger runs it next, in UTC (#Q6613). None without
    // that trigger, or while it is disabled.
    nextRunAt: z.string().optional(),
    updatedBy: db.ref(z.uuid().optional(), () => users.cols.id, {
      onDelete: "set null",
    }),
  }),
  indexes: [
    { columns: ["repositoryId", "slug"], unique: true },
    { columns: ["projectId", "repositoryId"] },
    { columns: ["nextRunAt"] },
  ],
});

export type CodeCiPipelineRow = Infer<typeof codeCiPipelines.schema>;
