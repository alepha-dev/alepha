import { type Infer, z } from "alepha";
import { users } from "alepha/api/users";
import { $entity, db } from "alepha/orm";

import { CODE_PULL_REQUEST_REVIEW_STATES } from "../schemas/codeReviewStateSchema.ts";
import { codePullRequests } from "./codePullRequests.ts";

/**
 * A review submitted on a Lore pull request (#Q5442, #E225).
 *
 * Rolled up into `pull_requests.review` by taking each reviewer's latest
 * non-`commented` verdict: any `changes_requested` wins, else any `approved`,
 * else `none`.
 */
export const codePullRequestReviews = $entity({
  name: "code_pull_request_reviews",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    pullRequestId: db.ref(z.uuid(), () => codePullRequests.cols.id, {
      onDelete: "cascade",
    }),
    authorId: db.ref(z.uuid().optional(), () => users.cols.id, {
      onDelete: "set null",
    }),
    state: z.enum(CODE_PULL_REQUEST_REVIEW_STATES).meta({ mode: "text" }),
    body: z.string().max(65_536).optional(),
    commitSha: z.string().max(64).optional(),
    createdAt: db.createdAt(),
  }),
  indexes: [{ columns: ["pullRequestId", "createdAt"] }],
});

export type CodePullRequestReviewRow = Infer<
  typeof codePullRequestReviews.schema
>;
