import { type Infer, z } from "alepha";
import { $entity, db } from "alepha/orm";

/**
 * The states a stored code delivery moves through, as GitHub's
 * (`GITHUB_DELIVERY_STATUSES`).
 */
export const CODE_DELIVERY_STATUSES = [
  "pending",
  // Claimed by one run, since `handledAt`: another leaves it alone until
  // the sweep's grace is past.
  "handling",
  "handled",
  "failed",
  "dropped",
] as const;

/**
 * One webhook delivery of a forge other than the GitHub App (#Q4971, epic
 * #E208): GitLab today. `github_deliveries` stays GitHub's in v1.
 *
 * Stored before it is answered, under its forge, its connection's routed
 * hook (`hookId`) and a dedupe key: GitLab's `X-Gitlab-Event-UUID`, or the
 * SHA-256 of the body on a GitLab too old to send one. The unique insert is
 * the dedupe. `payload` is kept until the delivery is handled or dropped;
 * rows are kept three days.
 *
 * `projectId` has no foreign key: a delivery is a log line.
 */
export const codeDeliveries = $entity({
  name: "code_deliveries",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    codeProvider: z.string().min(1).max(32),
    hookId: z.string().min(1).max(64),
    deliveryKey: z.string().min(1).max(100),
    event: z.string().min(1).max(64),
    action: z.string().max(64).optional(),
    projectId: z.integer().optional(),
    repositoryId: z.integer().optional(),
    status: z.enum(CODE_DELIVERY_STATUSES).meta({ mode: "text" }),
    attempts: z.integer(),
    lastError: z.string().max(500).optional(),
    payload: z.string().max(1_048_576).optional(),
    receivedAt: z.string(),
    handledAt: z.string().optional(),
  }),
  indexes: [
    { columns: ["codeProvider", "hookId", "deliveryKey"], unique: true },
    { columns: ["status", "receivedAt"] },
    { columns: ["receivedAt"] },
  ],
});

export type CodeDelivery = Infer<typeof codeDeliveries.schema>;
