import { type Infer, z } from "alepha";
import { $entity, db } from "alepha/orm";

import { projects } from "./projects.ts";
import { pullRequests } from "./pullRequests.ts";

export const LANDING_BATCH_STATUSES = [
  "open",
  "merged",
  "closed",
  "abandoned",
] as const;

export type LandingBatchStatus = (typeof LANDING_BATCH_STATUSES)[number];

/**
 * One landing batch of a project (#Q5106, epic #E211): the job pull
 * requests the lander took at once, stacked by the `land-pull-requests`
 * job into one landing pull request on `lore/land`.
 *
 * - `open` while it lands; `merged` when its landing pull request merged,
 *   `closed` when that one was closed unmerged, `abandoned` when its job
 *   ended without opening one, every source was skipped, or its runs were
 *   spent. Only an `open` batch holds its sources. An `open` batch may be
 *   held (`heldAt`) while the base branch is red (#Q5118).
 * - **At most one `open` batch per project**, enforced by the write:
 *   {@link openProjectId} holds the project id while the batch is open and
 *   is cleared when it ends, under a unique index. Two isolates inserting
 *   at once get one row and one refusal: that insert is the claim the
 *   lander's start relies on, never a read followed by a write.
 *
 * Its sources are `landing_batch_sources`.
 */
export const landingBatches = $entity({
  name: "landing_batches",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    projectId: db.ref(z.integer(), () => projects.cols.id, {
      onDelete: "cascade",
    }),
    status: db.default(
      z.enum(LANDING_BATCH_STATUSES).meta({ mode: "text" }),
      "open",
    ),
    /**
     * The project id while the batch is open, absent once it ended: the
     * unique index on it is the one-open-batch-per-project claim (several
     * NULLs never collide, in SQLite as in Postgres).
     */
    openProjectId: z.integer().optional(),
    /**
     * The job of its latest landing run.
     */
    jobId: z.uuid().optional(),
    /**
     * Landing runs started for it: the first, then at most two more when
     * its landing pull request stops being mergeable (#Q5101).
     */
    runs: db.default(z.integer().min(0), 0),
    /**
     * Its landing pull request, once the job opened it.
     */
    landingPullRequestId: db.ref(
      z.uuid().optional(),
      () => pullRequests.cols.id,
      { onDelete: "set null" },
    ),
    /**
     * Why it ended `abandoned`, for its job page and the sources' comments;
     * while it is held, why the landing run held it.
     */
    reason: z.string().max(1000).optional(),
    /**
     * Since when its landing run held it because the base branch fails a
     * check (#Q5118, `landing_hold`): the lander waits, counts no run and
     * gives nothing up, and the next merge into the base resumes it.
     */
    heldAt: z.string().optional(),
    createdAt: db.createdAt(),
    updatedAt: db.updatedAt(),
    endedAt: z.string().optional(),
  }),
  indexes: [
    { columns: ["openProjectId"], unique: true },
    { columns: ["projectId", "createdAt"] },
  ],
});

export type LandingBatch = Infer<typeof landingBatches.schema>;
