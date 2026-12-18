import { type Infer, z } from "alepha";

import { pullRequests } from "../entities/pullRequests.ts";

/**
 * A pull request's state as a page, MCP or the CLI shows it beside its
 * record (#Q4367): from Lore's own row, kept from GitHub's deliveries.
 * `url` is the record's, as it was asked for.
 */
export const pullRequestStateSchema = pullRequests.schema
  .pick({
    number: true,
    title: true,
    state: true,
    checks: true,
    review: true,
    queued: true,
    workflows: true,
    headRef: true,
    baseRef: true,
    authorLogin: true,
    mergeableState: true,
    failingChecks: true,
    mergedAt: true,
  })
  .extend({
    url: z.string(),
    /**
     * Whether the lander skipped this pull request at its current head sha
     * (#Q5545), populated on job and status-bar reads.
     */
    skipped: z.boolean().optional(),
  });

export type PullRequestState = Infer<typeof pullRequestStateSchema>;
