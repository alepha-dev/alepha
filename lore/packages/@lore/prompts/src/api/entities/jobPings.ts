import { hostJobs, subscriptionChannelSchema, users } from "@lore/core/schemas";
import { type Infer, z } from "alepha";
import { $entity, db } from "alepha/orm";

/**
 * "Notify me when it's done" (#Q5897): a member told once of the end of one
 * agent job, whatever its outcome, then the row is gone.
 *
 * A table of its own rather than an `event_subscriptions` row: it is about
 * one job and lasts as long as it, so it never shows among the lasting
 * notifications of Settings > Notifications. Deleting the job deletes it.
 *
 * It holds no project id: a job is always read with its ping, and a merged
 * project's jobs bring theirs along.
 */
export const jobPings = $entity({
  name: "job_pings",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    createdAt: db.createdAt(),
    jobId: db.ref(z.uuid(), () => hostJobs.cols.id, { onDelete: "cascade" }),
    memberId: db.ref(z.uuid(), () => users.cols.id, { onDelete: "cascade" }),
    /**
     * Where the member themselves is told: `inapp`, `email`, `push`.
     */
    channels: z.array(subscriptionChannelSchema).max(3),
    /**
     * The project's notification channels told too, by id. A soft reference:
     * a channel deleted since is told nothing.
     */
    projectChannelIds: z.array(z.string().max(64)).max(20),
  }),
  indexes: [
    { columns: ["jobId", "memberId"], unique: true },
    { columns: ["memberId"] },
  ],
});

export type JobPing = Infer<typeof jobPings.schema>;
