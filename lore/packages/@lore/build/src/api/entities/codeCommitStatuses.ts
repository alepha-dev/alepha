import { type Infer, z } from "alepha";
import { users } from "alepha/api/users";
import { $entity, db } from "alepha/orm";

import { CODE_COMMIT_STATUS_STATES } from "../schemas/codeCommitStatusStateSchema.ts";
import { codeRepositories } from "./codeRepositories.ts";

/**
 * A commit check status recorded on a Lore Git commit (#Q5442, #E225).
 *
 * Unique per `(repositoryId, sha, context)`. Rolled up into matching open/draft
 * pull requests' `checks`, `statuses`, and `failingChecks` (with zero rows
 * rolling up to `checks: "none"`).
 */
export const codeCommitStatuses = $entity({
  name: "code_commit_statuses",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    repositoryId: db.ref(z.integer(), () => codeRepositories.cols.id, {
      onDelete: "cascade",
    }),
    sha: z.string().min(40).max(64),
    context: z.string().min(1).max(200),
    state: z.enum(CODE_COMMIT_STATUS_STATES).meta({ mode: "text" }),
    description: z.string().max(500).optional(),
    targetUrl: z.string().max(500).optional(),
    createdBy: db.ref(z.uuid().optional(), () => users.cols.id, {
      onDelete: "set null",
    }),
    createdAt: db.createdAt(),
    updatedAt: db.updatedAt(),
  }),
  indexes: [
    { columns: ["repositoryId", "sha", "context"], unique: true },
    { columns: ["repositoryId", "sha"] },
  ],
});

export type CodeCommitStatusRow = Infer<typeof codeCommitStatuses.schema>;
