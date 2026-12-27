import { projects, users } from "@lore/core/schemas";
import { type Infer, z } from "alepha";
import { $entity, db } from "alepha/orm";

import { feedbackSourceSchema } from "../schemas/feedbackSourceSchema.ts";

/**
 * Feedback is user-submitted bug reports and feature requests. Each item
 * lands in an inbox the project owner triages: accepted (and promoted to
 * one or more quests) or rejected.
 *
 * The link lives on the quest, as `quests.feedbackId` — there is no
 * `promotedQuestId` column here, and there never was one. Keeping the pointer
 * on that side is what allows a single accepted feedback item to spawn
 * several quests, and it means deleting a quest leaves no dangling reference
 * to chase.
 *
 * Submitters must be authenticated — anonymous submissions are not allowed.
 * Feedback can carry attachments (screenshots, CSVs, logs) to give triagers
 * enough context to decide and, eventually, for AI tooling to read.
 */
export const feedback = $entity({
  name: "feedback",
  schema: z.object({
    id: db.primaryKey(z.integer()),
    /**
     * Per-project sequential id, 1-based. Stable user-facing reference used
     * in MCP responses and UI display ("#5"). Allocated by
     * `$sequence(scope=projectId)` on insert.
     */
    shortId: z.integer().min(1),
    createdAt: db.createdAt(),
    deletedAt: db.deletedAt(),
    projectId: db.ref(z.integer(), () => projects.cols.id, {
      onDelete: "cascade",
    }),
    reporterUserId: db.ref(z.uuid().optional(), () => users.cols.id, {
      onDelete: "cascade",
    }),
    title: z.string().min(1).max(200),
    description: z.string().max(10_000),
    status: z.enum(["pending", "accepted", "rejected"]).meta({ mode: "text" }),
    /**
     * When, and by whom, the report was accepted or rejected (#Q3005), so time
     * to triage can be measured. Set by `acceptFeedback` and `rejectFeedback`,
     * and only there: a report never goes back to pending today, and whatever
     * adds that path clears both.
     *
     * Rows triaged before this existed were backfilled from their audits; one
     * whose audit is gone stays empty, and reads as "unknown", never as fast.
     *
     * ⚠️ Optional with NO `db.default(...)`, so the migration is a plain
     * additive `ALTER TABLE ADD COLUMN`, and `.optional()` INSIDE `db.ref`, or
     * no foreign key is generated.
     */
    triagedAt: z.datetime().optional(),
    triagedBy: db.ref(z.uuid().optional(), () => users.cols.id, {
      onDelete: "set null",
    }),
    /**
     * Attachment file ids (uploaded via `POST /projects/:id/feedback/attachments`).
     * Stored as `uuid[]` mirroring `quests.attachments`.
     */
    attachments: db.default(z.array(z.uuid()), []),
    /**
     * Free-form tags. The `key=value` convention is documentation, not law —
     * common keys: `type=bug|feature`, `host=lore.alepha.app`, `path=/foo`,
     * `severity=high`. Used for inbox filtering and reporting context.
     */
    tags: db.default(z.array(z.string().max(100)).max(20), []),
    /**
     * Provenance of an embedded submission. `null`/absent for first-party
     * feedback (the in-app `/p/:id/request` form). When feedback arrives
     * via a sigil-embedded widget the embedding page supplies this block so
     * the project owner sees where it came from.
     *
     * ⚠️ SECURITY: `hostUrl`, `hostPath` and `userAgent` are 100%
     * attacker-controlled (the embedding page sets them). They are shown to
     * the project owner — render them as escaped plain text only, NEVER
     * through markdown / `dangerouslySetInnerHTML`. See folio #12.
     *
     * Optional + nullable so the column is an additive `ALTER TABLE ... ADD
     * COLUMN` migration — safe on SQLite, no table rebuild.
     *
     * Shape lives in `feedbackSourceSchema` (shared with the request body).
     */
    source: feedbackSourceSchema.optional(),
    /**
     * Written by someone outside the project's team (#Q3987): set at submit
     * when the reporter's rank does not read the inbox (`feedback:read`), and
     * never cleared, by an edit or anything else. `source` is the widget's
     * claim and the reporter's to forge; this is Lore's own fact.
     *
     * What it drives: no agent reads it until a member trusted it by hand
     * (`trustedAt`, #Q4216), on any runner; the caution section in the
     * agent's prompt; and the marker on any quest created from it, which an
     * agent then works only once a member confirms its text (a quest created
     * from a trusted item is born confirmed).
     */
    untrusted: db.default(z.boolean(), false),
    /**
     * When, and by whom, a member confirmed an untrusted item by hand
     * (#Q4216): from then on an agent may triage it, and it joins the inbox's
     * global triage. `untrusted && !trustedAt` reads as "no agent". Set only
     * by `trustFeedback`, which takes a signed-in session and nothing else.
     *
     * ⚠️ Optional with NO `db.default(...)`, so the migration is a plain
     * additive `ALTER TABLE ADD COLUMN`, and `.optional()` INSIDE `db.ref`, or
     * no foreign key is generated.
     */
    trustedAt: z.datetime().optional(),
    trustedBy: db.ref(z.uuid().optional(), () => users.cols.id, {
      onDelete: "set null",
    }),
    /**
     * The last agent job that triaged this item (#Q3988), a host job id,
     * and when it was started.
     */
    agentJobId: z.uuid().optional(),
    agentTriagedAt: z.string().optional(),
  }),
  /**
   * ⚠️ `feedback` is a SET NULL parent of `quests.feedbackId`. Its old
   * CASCADE child `feedback_comments` (#1281) is gone (#E185, #Q4928), but
   * any future migration that REBUILDS this table (the drizzle
   * `CREATE __new` / `INSERT FROM SELECT` / `DROP` pattern) still unlinks
   * every quest from its feedback unless `PRAGMA foreign_keys=OFF` holds,
   * which a migration cannot count on; `migration-safety.spec.ts` refuses it. See
   * `apps/lore/AGENTS.md` → "Migration safety on SQLite".
   */
  indexes: [
    { columns: ["projectId", "status", "deletedAt"] },
    { columns: ["projectId", "createdAt"] },
    { columns: ["projectId", "shortId"], unique: true },
    { columns: ["reporterUserId", "createdAt"] },
  ],
});

export type Feedback = Infer<typeof feedback.schema>;
export type FeedbackInsert = Infer<typeof feedback.insertSchema>;
