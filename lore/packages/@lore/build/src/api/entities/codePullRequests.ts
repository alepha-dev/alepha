import { projects } from "@lore/core/schemas";
import { type Infer, z } from "alepha";
import { users } from "alepha/api/users";
import { $entity, db } from "alepha/orm";

import { CODE_MERGE_STRATEGIES } from "../schemas/codeMergeStrategySchema.ts";
import { CODE_PULL_REQUEST_STATES } from "../schemas/codePullRequestStateSchema.ts";
import { codeRepositories } from "./codeRepositories.ts";

/**
 * A native pull request hosted inside a Lore Git repository (#Q5442, #E225).
 *
 * Per-repository monotonic `number` is allocated by `$sequence` keyed on
 * `codePullRequestNumber`. Kept transactionally in sync with `@lore/core`'s
 * `pull_requests` table whenever the repository is the project's connected
 * `project_repositories` row.
 */
export const codePullRequests = $entity({
  name: "code_pull_requests",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    projectId: db.ref(z.integer(), () => projects.cols.id, {
      onDelete: "cascade",
    }),
    repositoryId: db.ref(z.integer(), () => codeRepositories.cols.id, {
      onDelete: "cascade",
    }),
    number: z.integer().min(1),
    title: z.string().min(1).max(500),
    body: z.string().max(65_536).optional(),
    headRef: z.string().min(1).max(255),
    baseRef: z.string().min(1).max(255),
    headSha: z.string().max(64),
    state: z.enum(CODE_PULL_REQUEST_STATES).meta({ mode: "text" }),
    mergeableState: z.string().max(20).optional(),
    mergeStrategy: z
      .enum(CODE_MERGE_STRATEGIES)
      .meta({ mode: "text" })
      .optional(),
    mergeCommitSha: z.string().max(64).optional(),
    authorId: db.ref(z.uuid().optional(), () => users.cols.id, {
      onDelete: "set null",
    }),
    mergedBy: db.ref(z.uuid().optional(), () => users.cols.id, {
      onDelete: "set null",
    }),
    readyAt: z.string().optional(),
    mergedAt: z.string().optional(),
    closedAt: z.string().optional(),
    createdAt: db.createdAt(),
    updatedAt: db.updatedAt(),
  }),
  indexes: [
    { columns: ["repositoryId", "number"], unique: true },
    { columns: ["repositoryId", "state"] },
    { columns: ["repositoryId", "headRef"] },
    { columns: ["projectId", "state"] },
  ],
});

export type CodePullRequestRow = Infer<typeof codePullRequests.schema>;
