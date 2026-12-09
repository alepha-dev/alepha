import { projects, users } from "@lore/core/schemas";
import { type Infer, z } from "alepha";
import { $entity, db } from "alepha/orm";

/**
 * The reporters a project trusts (#Q4725): a member read one of their
 * feedback items and chose to trust the person rather than the item, so
 * their pending untrusted items were trusted with them, and what they write
 * next arrives already trusted (`feedback.trustedAt` set at submit, with
 * `untrusted` kept as Lore's fact of origin).
 *
 * Per project, never instance-wide: the same person is still an outsider
 * everywhere else. A row is written and deleted by a signed-in member with
 * `feedback:triage` only (`FeedbackController.trustReporter` and
 * `untrustReporter`), never by an API key, a job key or the MCP. Deleting
 * one leaves the items already trusted as they are.
 *
 * A new table, so the migration is a plain `CREATE TABLE`. It is a leaf:
 * nothing references it. A row goes with its project or its reporter
 * (cascade). It does not outlive the right of the member who gave it
 * (#Q4786): `FeedbackTrustedReporters` removes it once they leave the
 * project, lose `feedback:triage`, or are deleted (`trustedBy` set null).
 */
export const feedbackTrustedReporters = $entity({
  name: "feedback_trusted_reporters",
  schema: z.object({
    id: db.primaryKey(z.integer()),
    createdAt: db.createdAt(),
    projectId: db.ref(z.integer(), () => projects.cols.id, {
      onDelete: "cascade",
    }),
    userId: db.ref(z.uuid(), () => users.cols.id, {
      onDelete: "cascade",
    }),
    /**
     * The member who trusted the reporter: what an item submitted later
     * records as its `trustedBy`.
     */
    trustedBy: db.ref(z.uuid().optional(), () => users.cols.id, {
      onDelete: "set null",
    }),
  }),
  indexes: [{ columns: ["projectId", "userId"], unique: true }],
});

export type FeedbackTrustedReporter = Infer<
  typeof feedbackTrustedReporters.schema
>;
