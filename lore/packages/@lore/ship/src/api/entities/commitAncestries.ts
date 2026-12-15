import { projects } from "@lore/core/schemas";
import { type Infer, z } from "alepha";
import { $entity, db } from "alepha/orm";

/**
 * Whether a commit recorded on a quest is in a deployed commit's history,
 * as GitHub answered it once (#Q5184), or as the pusher's own clone did
 * (`git merge-base --is-ancestor`, #Q5186).
 *
 * A commit linked to a quest after the push that walked it reaches no
 * stored set (`commit_quest_sets`), so the copy running it would count the
 * quest behind for ever. `CommitAncestryService` asks the connected
 * repository instead, and keeps the answer here: ancestry between two
 * commits never changes, so a row is good for good, and a read asks GitHub
 * only for a pair it has never seen.
 *
 * `projectId` cascades: wiping a project wipes its answers. Nothing
 * references this table, so it is a leaf.
 */
export const commitAncestries = $entity({
  name: "commit_ancestries",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    createdAt: db.createdAt(),
    projectId: db.ref(z.integer(), () => projects.cols.id, {
      onDelete: "cascade",
    }),
    /**
     * The sha recorded on the quest, lowercase, as recorded: 7 to 40
     * characters.
     */
    commitSha: z.string().min(7).max(40),
    /**
     * The deployed commit it was compared with, lowercase.
     */
    headSha: z.string().min(7).max(40),
    /**
     * `commitSha` is `headSha` or one of its ancestors.
     */
    ancestor: z.boolean(),
  }),
  indexes: [{ columns: ["projectId", "headSha", "commitSha"], unique: true }],
});

export type CommitAncestry = Infer<typeof commitAncestries.schema>;
