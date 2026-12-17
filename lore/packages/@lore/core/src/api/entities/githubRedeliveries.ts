import { type Infer, z } from "alepha";
import { $entity, db } from "alepha/orm";

/**
 * A redelivery Lore asked GitHub for (#Q4364): once per GUID, so the next
 * hourly pass does not ask again. A separate table from the deliveries, so
 * asking never stores the GUID the redelivery itself will carry.
 */
export const githubRedeliveries = $entity({
  name: "github_redeliveries",
  schema: z.object({
    /**
     * The delivery's GUID.
     */
    id: db.primaryKey(z.string().min(1).max(64)),
    /**
     * GitHub's id of the delivery, as its digits: it passes 2^53 (#Q5335).
     */
    hookDeliveryId: z.string().regex(/^\d{1,30}$/),
    askedAt: z.string(),
  }),
  indexes: [{ columns: ["askedAt"] }],
});

export type GitHubRedelivery = Infer<typeof githubRedeliveries.schema>;
