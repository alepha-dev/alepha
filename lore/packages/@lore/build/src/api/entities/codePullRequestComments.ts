import { type Infer, z } from "alepha";
import { users } from "alepha/api/users";
import { $entity, db } from "alepha/orm";

import { CODE_DIFF_SIDES } from "../schemas/codeDiffSideSchema.ts";
import { codePullRequests } from "./codePullRequests.ts";

/**
 * A general or inline diff comment on a Lore pull request (#Q5442, #E225).
 *
 * Inline comments anchor on `(path, side, line, commitSha)` and show as
 * outdated once `commitSha !== pr.headSha`. Replies reference a root comment
 * via `parentId`; resolution state lives on the root comment.
 */
export const codePullRequestComments = $entity({
  name: "code_pull_request_comments",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    pullRequestId: db.ref(z.uuid(), () => codePullRequests.cols.id, {
      onDelete: "cascade",
    }),
    authorId: db.ref(z.uuid().optional(), () => users.cols.id, {
      onDelete: "set null",
    }),
    body: z.string().min(1).max(65_536),
    parentId: db.ref(
      z.uuid().optional(),
      () => codePullRequestComments.cols.id,
      { onDelete: "cascade" },
    ),
    path: z.string().max(1024).optional(),
    side: z.enum(CODE_DIFF_SIDES).meta({ mode: "text" }).optional(),
    line: z.integer().min(1).optional(),
    commitSha: z.string().max(64).optional(),
    resolvedAt: z.string().optional(),
    resolvedBy: db.ref(z.uuid().optional(), () => users.cols.id, {
      onDelete: "set null",
    }),
    createdAt: db.createdAt(),
    updatedAt: db.updatedAt(),
  }),
  indexes: [
    { columns: ["pullRequestId", "createdAt"] },
    { columns: ["parentId"] },
  ],
});

export type CodePullRequestCommentRow = Infer<
  typeof codePullRequestComments.schema
>;
