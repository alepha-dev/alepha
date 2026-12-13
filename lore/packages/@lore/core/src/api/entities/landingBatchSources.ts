import { type Infer, z } from "alepha";
import { $entity, db } from "alepha/orm";

import { landingBatches } from "./landingBatches.ts";
import { pullRequests } from "./pullRequests.ts";

export const LANDING_SOURCE_OUTCOMES = ["taken", "landed", "skipped"] as const;

export type LandingSourceOutcome = (typeof LANDING_SOURCE_OUTCOMES)[number];

/**
 * A job pull request a landing batch took (#Q5106, epic #E211): the head
 * sha it was taken at, and what came of it. `taken` while the batch lands,
 * `landed` when the landing pull request merged with it, `skipped` when the
 * landing job left it out (`landing_skip`), with the reason.
 *
 * A pull request skipped at a head sha is not ready to land again until a
 * new push moves its head, or a member asks Land the PR on it, which clears
 * {@link skippedAt}: that is what keeps every landing run from taking and
 * skipping it again (#Q5101).
 *
 * The quests and epics it carried when taken are kept, so the merge hook
 * completes what the batch landed even when a record moved since.
 */
export const landingBatchSources = $entity({
  name: "landing_batch_sources",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    batchId: db.ref(z.uuid(), () => landingBatches.cols.id, {
      onDelete: "cascade",
    }),
    projectId: z.integer(),
    pullRequestId: db.ref(z.uuid(), () => pullRequests.cols.id, {
      onDelete: "cascade",
    }),
    headSha: z.string().max(64),
    outcome: db.default(
      z.enum(LANDING_SOURCE_OUTCOMES).meta({ mode: "text" }),
      "taken",
    ),
    /**
     * Why the landing job skipped it.
     */
    reason: z.string().max(2000).optional(),
    /**
     * When the skip was recorded, until Land the PR clears it.
     */
    skippedAt: z.string().optional(),
    /**
     * A member's note from Land the PR, rendered under this source in the
     * landing run (#Q5101).
     */
    note: z.string().max(2000).optional(),
    questIds: db.default(z.array(z.integer()), []),
    epicIds: db.default(z.array(z.integer()), []),
    createdAt: db.createdAt(),
    updatedAt: db.updatedAt(),
  }),
  indexes: [
    { columns: ["batchId"] },
    { columns: ["pullRequestId", "headSha"] },
  ],
});

export type LandingBatchSource = Infer<typeof landingBatchSources.schema>;
