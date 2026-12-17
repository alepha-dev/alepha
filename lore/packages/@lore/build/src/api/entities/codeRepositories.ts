import { projects } from "@lore/core/schemas";
import { type Infer, z } from "alepha";
import { users } from "alepha/api/users";
import { $entity, db } from "alepha/orm";

/**
 * A git repository hosted by Lore (#E162, restored in #E219).
 *
 * - Auto-increment integer primary key (`id`) so `project_repositories.repositoryId`
 *   and compact commit-index foreign keys reference it directly.
 * - `backendRef` is a unique UUID naming the bare directory on disk
 *   (`$DATA_DIR/git/<backendRef>.git`) and its backup container
 *   (`code-backup-<backendRef>`). A project merge moves the row without
 *   touching disk or object storage.
 * - `projectId` uses `onDelete: "restrict"`: `BuildProjectDeletion` deletes
 *   every bare repository and row before the project row is removed.
 */
export const codeRepositories = $entity({
  name: "code_repositories",
  schema: z.object({
    id: db.primaryKey(z.integer()),
    projectId: db.ref(z.integer(), () => projects.cols.id, {
      onDelete: "restrict",
    }),
    slug: z.string().min(1).max(64),
    defaultBranch: db.default(z.string().min(1).max(255), "main"),
    backendRef: z.string().min(1).max(128),
    createdBy: db.ref(z.uuid().optional(), () => users.cols.id, {
      onDelete: "set null",
    }),
    createdAt: db.createdAt(),
    updatedAt: db.updatedAt(),
  }),
  indexes: [
    { columns: ["projectId", "slug"], unique: true },
    { columns: ["backendRef"], unique: true },
  ],
});

export type CodeRepository = Infer<typeof codeRepositories.schema>;
