import { botSignatureSchema, projects } from "@lore/core/schemas";
import { prioritySchema } from "@lore/core/schemas";
import { type Infer, z } from "alepha";
import { users } from "alepha/api/users";
import { $entity, db } from "alepha/orm";

import { pullRequestSchema } from "../schemas/pullRequestSchema.ts";
import { questCommitSchema } from "../schemas/questCommitSchema.ts";
import { questSourceSchema } from "../schemas/questSourceSchema.ts";
import { epics } from "./epics.ts";
import { feedback } from "./feedback.ts";
import { questHistoryEvents } from "./questHistoryEvents.ts";
import { releases } from "./releases.ts";

export const quests = $entity({
  name: "quests",
  schema: z.object({
    id: db.primaryKey(z.integer()),
    /**
     * Per-project sequential id, 1-based. Stable user-facing reference used
     * in URLs (`/:projectSlug/q/:shortId`) and UI display ("#42"). Allocated
     * by `$sequence(scope=projectId)` on insert. The global `id` remains the
     * canonical PK for foreign keys and stable MCP/agent references.
     */
    shortId: z.integer().min(1),
    createdAt: db.createdAt(),
    updatedAt: db.updatedAt(),
    deletedAt: db.deletedAt(),
    /**
     * Optimistic lock (#Q2546). Bumped by every Repository update, checked by
     * `save()`: a status change that `save()`s the row it read answers 409
     * when another write landed in between, instead of reverting it. A
     * transaction does not do that job: the row was read before it began.
     */
    version: db.version(),
    title: z.string(),
    description: z.string().meta({ size: "rich" }),
    area: z.string(),
    priority: prioritySchema.meta({ mode: "text" }),
    /**
     * T-shirt size, 1 (XS) to 5 (XL). Answers "is this chunky work or is it
     * ready-to-go", as a claim about scope rather than duration: `L` never
     * promises a number of hours the way `estimateMinutes` does, so an agent
     * filling it in picks a bucket instead of inventing a figure.
     *
     * Mandatory, defaulting to 3 (M): the value every pre-existing row was
     * backfilled with, and the one the create form pre-selects. Storing the
     * ordinal rather than the label keeps ordering in SQL; `priority` is a
     * text enum, which is exactly why the questlog has to carry a
     * `PRIORITY_ORDER` map to sort it client-side.
     *
     * Deliberately NOT the `difficulty` mechanic erased on 2026-08-20. That
     * one graded the task, and implicitly whoever took it, on F/C/B/A/S rank
     * letters no one could read without a glossary. Size describes the work.
     */
    size: db.default(z.integer().min(1).max(5), 3),
    /**
     * Optional, glanceable time estimate in minutes — "how long might this
     * take". A motivation aid surfaced in the questlog as a small `~15m`
     * pill, so a viewer can pick a quest that fits the time they have.
     * Deliberately NOT estimate-vs-actual — that role belongs to
     * `timerSessions`. `undefined`
     * means no estimate. Stored as raw minutes; the UI offers coarse presets
     * (5m…1d, where 1d = one 480-minute workday) plus a custom input.
     */
    estimateMinutes: z.integer().min(1).optional(),
    acceptedAt: z.datetime().optional(),
    completedAt: z.datetime().optional(),
    /**
     * Set beside `completedAt` while a pull request the quest carries (its
     * own, else its epic's, open or draft) has not merged (#Q5099, epic
     * #E211): the quest reads `landing`. `completedAt` stays, so the
     * dependency gate and every completion reader are unchanged. Cleared by
     * the merge hook, a person's pull request closed, or Mark landed; a
     * job's pull request closed unmerged reopens the quest instead.
     */
    landingAt: z.datetime().optional(),
    /**
     * Set while the quest is in optional `review` (#E241, #Q5712): work is
     * ready for human review on its branch before `landing`. `acceptedAt`
     * stays set underneath so Request Changes clears `reviewAt` and returns
     * cleanly to `in_progress`. Optional with no `db.default(...)` for a
     * plain additive migration.
     */
    reviewAt: z.datetime().optional(),
    /**
     * Stamped when a member approves the quest from `review` (#E241, #Q5712).
     */
    reviewedAt: z.datetime().optional(),
    reviewedBy: db.ref(z.uuid().optional(), () => users.cols.id, {
      onDelete: "set null",
    }),
    /**
     * Optional deadline, shown as a chip on the quest and a row in its rail.
     *
     * Distinct from `reminderInterval` / `reminderNextAt`, which are a
     * recurring nudge to the assignee and say nothing about when the work is
     * wanted. Nullable and never backfilled: a quest without a deadline is
     * the normal case, not a missing value.
     */
    dueAt: z.datetime().optional(),
    /**
     * Manual position within a kanban column, as a lexicographic fractional
     * index (see `BoardRank`). Absent means "never ranked": the board falls
     * back to `priority desc, updatedAt desc`, which is exactly what it
     * sorted by before this column existed.
     *
     * A string, not a float. Dropping a card between the same two
     * neighbours repeatedly halves a float's gap and silently reorders the
     * column once the mantissa runs out; a string can always take one more
     * character.
     *
     * Ranks are assigned per column, lazily, the first time somebody
     * reorders it — so no backfill was needed and an untouched board looks
     * exactly as it did. Within a column, cards are therefore either all
     * ranked or all unranked, never mixed.
     *
     * NB: `z.optional` with NO `db.default(...)`. `quests` is the parent of
     * its own `dependsOn` self-reference and of cascade children, so a table
     * rebuild on SQLite would erase every questline link (the discussion left
     * for core's `comments` with #E185; the rule stands for what remains).
     * The migration is a single nullable `ADD COLUMN`,
     * copying `20260820173939_fuzzy_pandemic` (`dueAt`).
     */
    boardRank: z.string().min(1).max(64).optional(),
    /**
     * Set when the quest is shelved — deliberately set aside as out of
     * scope for now, without deleting it. Shelving hands an accepted or
     * held quest back to `todo` first (#Q3546), and a completed one is
     * refused, so this is never set alongside `acceptedAt` or
     * `completedAt`. Shelved quests are hidden from the default quest
     * list and excluded from progress/stats denominators; they come back
     * via `unshelveQuest` (or implicitly, by accepting them).
     */
    shelvedAt: z.datetime().optional(),
    shelvedBy: db.ref(z.uuid().optional(), () => users.cols.id, {
      onDelete: "set null",
    }),
    /**
     * Whether `shelvedAt` was set by shelving the quest's EPIC (#E78), so
     * `unshelveEpic` brings back exactly these and leaves alone the quests
     * that were shelved one by one before. Set with `shelvedAt` by
     * `shelveEpic`, cleared by `unshelveEpic`; absent reads as false, which
     * is every row written before it existed. While the epic is shelved
     * nothing else can unshelve, accept, move or delete one of its quests
     * (`EpicWorkflowService`), so the mark cannot go stale. A column and not
     * a `history` entry because unshelve finds them with one `WHERE`
     * (folio #1365).
     *
     * ⚠️ Optional with NO `db.default(...)`, so the migration is a plain
     * additive `ALTER TABLE ADD COLUMN`: same reasoning as `heldAt` below.
     */
    shelvedWithEpic: z.boolean().optional(),
    /**
     * Set when the quest is put on hold: blocked on something outside
     * itself, with a reason, until somebody lifts it. `dependsOn` covers
     * "waiting on another quest" and nothing else; this covers waiting on
     * an answer, a credential, a decision, a deploy window.
     *
     * Reachable from `todo` and from `in_progress`, and that is why the status
     * derived from it works at all: `acceptedAt` is left untouched
     * underneath, so `unholdQuest` restores the previous status by clearing
     * two columns and needs no record of where the hold came from. See
     * `QuestResourceMapper.questStatus` for the precedence.
     *
     * ⚠️ There is no `heldReason` column. The reason is a comment on the
     * quest, posted by `holdQuest` in the same request (and the hold undone
     * if it cannot be), so that
     * `@mentions` reach people through `MentionNotifier` and the reason
     * lands in the Discussion feed where the conversation already is. A
     * column would be a second copy to keep in sync with the thread.
     *
     * ⚠️ Optional with NO `db.default(...)`, so the migration is a plain
     * additive `ALTER TABLE ADD COLUMN`. A column DEFAULT triggers a table
     * rebuild, and on SQLite `DROP TABLE quests` fires `dependsOn`'s SET NULL
     * against the copied rows AND cascades into its children, wiping every
     * questline link. See `apps/lore/AGENTS.md` →
     * "Migration safety on SQLite". Same reasoning as `epicId` and `commits`.
     */
    heldAt: z.datetime().optional(),
    heldBy: db.ref(z.uuid().optional(), () => users.cols.id, {
      onDelete: "set null",
    }),
    /**
     * When a dated hold lifts on its own (#Q4408): the hourly sweep
     * (`QuestHoldLifts`) finds every hold whose date has passed, lifts it,
     * puts the quest back in To do and says so in the discussion. Absent on a
     * hold with no date, which waits for somebody to lift it, as before.
     * Set by `holdQuest`, cleared wherever `heldAt` is.
     *
     * ⚠️ Optional with NO `db.default(...)`, so the migration is a plain
     * additive `ALTER TABLE ADD COLUMN`, for the reason `heldAt` gives.
     */
    heldUntil: z.datetime().optional(),
    /**
     * Set while the quest is a draft: specified, not ready to be taken
     * (#E178, folio #1552). `QuestResourceMapper.questStatus` reads it below
     * `shelved` and above `todo`, so a draft only ever replaces `todo`: a
     * shelved or held draft reads `shelved` or `on_hold`, keeps this column
     * underneath, and reads `draft` again when it comes back. Accept and hold
     * refuse any quest carrying it, whatever it reads.
     *
     * A loose quest is a draft when somebody asked (`draft: true` at
     * creation, or `draftQuest`); a quest filed under an epic is one when its
     * epic is `draft`, and the epic's status writes it on its quests.
     * `QuestDraftService` is the only writer, of this column and of
     * `readyAt`, but for a quest moved into a draft release, stamped here by
     * the write that moves it (`QuestUpdateService`, #Q6382).
     *
     * ⚠️ Optional with NO `db.default(...)`, so the migration is a plain
     * additive `ALTER TABLE ADD COLUMN`, for the reason `heldAt` gives.
     */
    draftAt: z.datetime().optional(),
    /**
     * When the quest last left draft: marked ready by hand, or released by
     * its epic being marked ready. Lead time starts here when it is set
     * (#Q4377). Holds the last time only: a quest drafted twice keeps the
     * second release. Never cleared, and absent on a quest that was never a
     * draft. Written by `QuestDraftService` only.
     *
     * ⚠️ Optional with NO `db.default(...)`, as `draftAt`.
     */
    readyAt: z.datetime().optional(),
    /**
     * Free-form summary set when the quest closes — what was actually
     * done. Editable post-completion via `updateQuest` (project memory
     * is meant to be curated). Surfaced to humans in the quest view +
     * history timeline preview, and returned by MCP `quest_get` /
     * `project_context` so future agents can read prior summaries.
     */
    completionMessage: z.string().meta({ size: "rich" }).optional(),
    /**
     * Set whenever `completionMessage` is written or edited. Lets the UI
     * show an "edited <time> ago" hint so amendments are visible rather
     * than silently rewriting history.
     */
    completionMessageUpdatedAt: z.datetime().optional(),
    /**
     * Kanban sub-column the quest sits in while `status === "in_progress"`.
     * Only used when the project's `kanban` feature is on. Free-form text
     * that must match one of the project's configured `kanbanColumns`.
     * Cleared when the quest moves back to "New" or forward to "Completed".
     */
    kanbanColumn: z.string().optional(),
    objectives: db.default(
      z.array(
        z.object({
          /**
           * Per-quest integer identifier, stable across reorders / edits.
           * New objectives get `max(existing) + 1` (`QuestService
           * .ensureObjectiveIds`). Rows that predate the field were numbered
           * by position in `20261004234306_objective_ids_tag_change` (#E74).
           */
          id: z.integer().min(0),
          title: z.string(),
          completed: z.boolean(),
          /**
           * Why this objective was skipped rather than done, set when the
           * quest was completed with it still unticked.
           *
           * A waived objective is NOT marked completed: it stays unticked
           * and carries the reason instead. That is the whole point. A box
           * ticked by someone who did not do the work looks exactly like a
           * real one, which is worse than an honest gap, and the gate used
           * to leave no third option.
           *
           * Written only by `completeQuest`, never by an objectives edit:
           * waiving is part of closing a quest, not a property of the
           * objective that anyone can set in passing.
           */
          waivedReason: z.string().optional(),
          waivedBy: z.uuid().optional(),
          waivedAt: z.datetime().optional(),
        }),
      ),
      [],
    ),
    projectId: db.ref(z.integer(), () => projects.cols.id, {
      onDelete: "cascade",
    }),
    releaseId: db.ref(z.integer().optional(), () => releases.cols.id, {
      onDelete: "set null",
    }),
    /**
     * Optional FK to the feedback this quest was spawned from. When set, the
     * reporter of that feedback can see the quest's progression on the
     * feedback status page even if they are not a project member.
     */
    feedbackId: db.ref(z.integer().optional(), () => feedback.cols.id, {
      onDelete: "set null",
    }),
    createdBy: db.ref(z.uuid(), () => users.cols.id, {
      onDelete: "cascade",
    }),
    /**
     * The bot that created it with that account's rights (#E251), from the
     * request's key and never from the request. Absent for a member's own
     * quest, and on every one from before it. Never answered as stored:
     * `QuestResourceMapper` resolves it for its reader, as it does the two
     * others (`agentBot`, `completedByBot`) and each `history` entry's `bot`.
     *
     * ⚠️ Optional with NO `db.default(...)`: a plain `ADD COLUMN`, for the
     * reason `heldAt` gives.
     */
    createdByBot: botSignatureSchema.optional(),
    /**
     * The quest's assignee, whoever owns it, whatever its status (#E196).
     * Named `acceptedBy` for history (no rename, no migration): until #E196
     * it was only written together with `acceptedAt`, the start. Now
     * `assignQuest` sets it alone, so a `todo` or draft quest may carry an
     * assignee who has not started it; `acceptedAt` alone says it started.
     * Every row from before #E196 pairs the two, so keeps its meaning.
     */
    acceptedBy: db.ref(z.uuid().optional(), () => users.cols.id, {
      onDelete: "set null",
    }),
    /**
     * The agent job working the quest (#Q4350): stamped when a job's key
     * accepts it, cleared by unassign, complete and shelve, and by the hand
     * back when the job ends, so a stamp says a job is on it now. A liveness
     * signal, not a resume handle. No foreign key: jobs are core's, and an
     * ended job's id is cleared rather than joined.
     */
    agentJobId: z.uuid().optional(),
    /**
     * The agent CLI that job runs (`claude`), copied from the job
     * with the stamp (#Q4353), so a list draws its icon with no read of
     * core's jobs per row. Set and cleared with `agentJobId`; absent when
     * the job named none and its host chose its only agent.
     */
    agentName: z.string().max(32).optional(),
    /**
     * The bot that job runs as (#E251), so a list draws its sprite. Set and
     * cleared with `agentJobId`; absent when the job is no bot's.
     */
    agentBot: botSignatureSchema.optional(),
    /**
     * The last agent job that accepted the quest (#Q4433, epic #E181): set
     * with `agentJobId`, only when a job's key accepts or assigns it, and
     * never cleared, not by a member's accept or assign, a complete, an
     * unassign, a shelve or the hand back. A job's steps are read from the
     * quests that name it, so once a job completes a quest this still says
     * which job did. No foreign key, as for `agentJobId`.
     */
    workedByJobId: z.uuid().optional(),
    /**
     * The branch the quest was worked on (#Q5815, epic #E247): the source
     * branch of the agent job whose key last accepted it (`e/<n>`, `q/<id>`,
     * a run's `b/<job>`), so the Lander groups landing quests by where their
     * commits are rather than by a name it infers. A member's accept leaves
     * it alone; a later job's accept overwrites it, and clears it when that
     * job's branch is never a landing source (`scratch/*`, `lore/land`). An
     * unassign, a shelve, its assignee's removal or the hand back when its
     * job ends unfinished clears it: the work starts over (#Q6940).
     * Absent: the Lander falls back to the Quest Flow name.
     */
    branch: z.string().max(200).optional(),
    completedBy: db.ref(z.uuid().optional(), () => users.cols.id, {
      onDelete: "set null",
    }),
    /**
     * The bot that completed it with that account's rights (#E251). Absent
     * when a member completed or approved it.
     */
    completedByBot: botSignatureSchema.optional(),
    history: z
      .array(
        z.object({
          at: z.datetime(),
          by: z.uuid(),
          action: z.enum([
            "updated",
            "assigned",
            "unassigned",
            "objective_completed",
            "objective_waived",
            "reminder_sent",
            "shelved",
            "unshelved",
            "held",
            "unheld",
            "drafted",
            "readied",
            /**
             * ⚠️ **No writer since epic #E48**, which deleted quest reopen,
             * and it must stay in this list anyway.
             *
             * `history` is a JSON column validated on READ. Any quest that
             * was ever dragged out of Done carries this value, and removing
             * it would make every one of those rows fail to decode - the
             * exact shape of the 2026-08-05 incident in AGENTS.md, where a
             * renamed required key inside a JSON column took every project
             * read down. The check the quest asked for (does production hold
             * one) could not be run from the build, and leaving a value
             * nothing writes costs nothing, while removing one something
             * might read costs everything.
             *
             * `questDiscussionEntries`'s `QuestEventAction` never listed it,
             * so the feed already renders these rows as a bare event.
             */
            "reopened",
            "moved",
            /**
             * The start was cleared and the assignee kept (#E196): an
             * unassign with `keepAssignee`, a dated hold lifting, a job
             * handing back a quest that was assigned to it before it
             * started. The quest is `todo` again, still its assignee's.
             */
            "stopped",
            /**
             * The quest left `landing` (#Q5099): its pull request merged,
             * a person's was closed, or a member marked it landed.
             */
            "landed",
            /**
             * Quest Flow review transitions (#E241, #Q5712).
             */
            "review_requested",
            "approved",
            "changes_requested",
          ]),
          /**
           * For `objective_completed` entries — the id of the toggled
           * objective. Optional for legacy history rows that pre-date
           * this field. When set, unchecking the matching objective
           * removes this exact row instead of appending a noisy "still
           * unchecked" event (see quest #23 — "History Spam").
           */
          objectiveId: z.integer().min(0).optional(),
          /**
           * For `assigned` entries where somebody handed the quest to
           * somebody else — the user who received it. Absent when the
           * actor took it themselves (`acceptQuest`), which is every
           * `assigned` row written before quest #1213, so reading this as
           * "self-assigned when missing" is correct for history too.
           *
           * ⚠️ Optional, and it has to stay that way. `history` is a JSON
           * column validated on read: making a key required here would
           * fail every existing row to decode, which is exactly how the
           * 2026-08-05 rename took production down (see AGENTS.md,
           * "Renaming a REQUIRED key inside a JSON column").
           */
          targetUserId: z.uuid().optional(),
          /**
           * For `assigned` entries: `false` when the assign started nothing,
           * the quest staying `todo` (or a draft) with an owner (#E196).
           * Absent on every row that started the quest, which is every
           * `assigned` row written before #E196, so the flow reports read
           * "absent" as a start. Optional, like every key here.
           */
          started: z.boolean().optional(),
          /**
           * For `moved` entries — the kanban sub-column the quest entered.
           *
           * This is what card aging measures from. `updatedAt` cannot do
           * the job: any edit resets it, so a card being actively discussed
           * looks freshly moved while a genuinely stalled one that got a
           * typo fix looks tended. The entry's `at` is the only honest
           * "when did this card arrive where it is" there is.
           *
           * Optional, like `targetUserId` and for the same reason: rows
           * written before this existed must still decode.
           */
          column: z.string().optional(),
          /**
           * For an `unassigned` entry the hand back wrote when the quest's
           * agent job ended (#Q4350): that job's id. Optional, like every
           * key here, so older rows decode and older code ignores it.
           */
          jobId: z.string().optional(),
          /**
           * The bot that did it with the rights of `by` (#E251), set by
           * `QuestHistoryEntries` alone. Optional, like every key here.
           */
          bot: botSignatureSchema.optional(),
          /**
           * For `updated` entries — which fields moved, so the feed can say
           * what happened instead of "updated the quest" for every edit
           * from a renamed title to an uploaded attachment (feedback #2004).
           *
           * `field` is a free-form string on purpose, NOT an enum. This is a
           * JSON column validated on read, so a value written by a later
           * version would fail an enum here and take every row with it -
           * exactly the failure mode `targetUserId` documents above. An
           * unknown field renders as the generic line instead.
           *
           * `from` / `to` are already display-shaped: a label, a list joined
           * for reading, or absent when the change has no value worth
           * printing (a description edit). The renderer does not resolve ids.
           *
           * Optional, like every other key here, and for the same reason:
           * rows written before this existed must still decode.
           */
          changes: z
            .array(
              z.object({
                field: z.string(),
                from: z.string().optional(),
                to: z.string().optional(),
              }),
            )
            .optional(),
        }),
      )
      .default([]),
    /**
     * Opt-in periodic reminder for the quest's assignee
     * (`acceptedBy`). One of the three cadence presets the UI offers.
     * `undefined` means no reminders are configured. Cleared on quest
     * completion or abandonment. The sweep maps the enum to a duration
     * via `REMINDER_INTERVAL_MS` to advance `reminderNextAt`.
     */
    reminderInterval: z
      .enum(["daily", "weekly", "monthly"])
      .meta({ mode: "text" })
      .optional(),
    /**
     * Timestamp at which the next reminder email should fire. Maintained
     * by `setQuestReminder` (set to now + interval on enable) and the
     * hourly reminder check (#Q3893), which advances it by
     * the interval after each send.
     * `undefined` when no reminder is configured or when the quest is
     * completed/abandoned.
     */
    reminderNextAt: z.datetime().optional(),
    timerSessions: db.default(
      z.array(
        z.object({
          startedAt: z.datetime(),
          stoppedAt: z.datetime().optional(),
        }),
      ),
      [],
    ),
    attachments: db.default(z.array(z.uuid()), []),
    /**
     * Free-form labels for the **nature** of the quest (`bug`, `feat`,
     * `chore`, `regression`, …) — orthogonal to `area`, which labels the
     * **module/scope**. Stored as a JSON array of normalized strings
     * (trimmed, lowercased, deduped). Filter via `like '%"value"%'` on
     * the serialized blob — mirrors the folio tag pattern.
     */
    tags: db.default(z.array(z.string()), []),
    /**
     * Optional predecessor quest in the same project. While the
     * predecessor's `completedAt` is null, `acceptQuest` refuses to
     * assign this quest — the UI surfaces a "Blocked by #N" badge that
     * flips to "Unblocked" once the predecessor closes. ON DELETE
     * SET NULL so deleting the predecessor doesn't cascade-wipe its
     * dependents (those keep going as standalone quests).
     */
    dependsOn: db.ref(z.integer().optional(), () => quests.cols.id, {
      onDelete: "set null",
    }),
    /**
     * Optional owning epic. The FK is `SET NULL`, but `deleteEpic` deletes
     * the epic's quests itself before the epic goes (#Q2666), through
     * `QuestDeletionService`, so the FK action only ever meets a quest that
     * was already soft-deleted. The column is never changed to `CASCADE`:
     * that is a rebuild of `quests`, and a cascade would skip the path that
     * clears dependents and links.
     *
     * ⚠️ Declared optional with NO `db.default(...)` so the migration is a
     * plain additive `ALTER TABLE ADD COLUMN`. A column DEFAULT triggers a
     * table rebuild on SQLite.
     */
    epicId: db.ref(z.integer().optional(), () => epics.cols.id, {
      onDelete: "set null",
    }),
    /**
     * Provenance for quests spawned by an automated source (currently the
     * Errors inbox forward-to-quest action). Absent for hand-authored
     * quests. Opaque JSON — adding fields to `questSourceSchema` never
     * needs a migration. See `questSourceSchema`.
     */
    source: questSourceSchema.optional(),
    /**
     * Born of untrusted feedback (#Q3987): set when the quest is created
     * from, or linked to, a feedback item written outside the team, and
     * never cleared. An agent works it (#Q3989) only once a member confirmed
     * its text, recorded below with who and when.
     */
    untrusted: db.default(z.boolean(), false),
    untrustedConfirmedAt: z.string().optional(),
    untrustedConfirmedBy: db.ref(z.uuid().optional(), () => users.cols.id, {
      onDelete: "set null",
    }),
    /**
     * What shipped for this quest, appended as commits land.
     *
     * ⚠️ Optional with NO `db.default(...)` so the migration is a plain
     * additive `ALTER TABLE ADD COLUMN`. A column DEFAULT triggers a table
     * rebuild, and on SQLite `DROP TABLE quests` fires `dependsOn`'s SET NULL
     * against the copied rows AND cascades into its children, wiping every
     * questline link. See `apps/lore/AGENTS.md` →
     * "Migration safety on SQLite". Same reasoning as `epicId`.
     *
     * A JSON array rather than a `quest_commits` table because a handful of
     * commits per quest is the expected shape, and a table would be a
     * second cascade child on `quests` to worry about forever.
     */
    commits: z.array(questCommitSchema).optional(),
    /**
     * The pull requests this quest shipped through, appended as they are
     * opened (#Q3707). A quest in an epic usually has none of its own: the
     * epic's one pull request is recorded on the epic, and the quest shows
     * that one.
     *
     * ⚠️ Optional with NO `db.default(...)`, so the migration is a plain
     * additive `ALTER TABLE ADD COLUMN`, for the reason `commits` gives.
     * A JSON array rather than a table for the same reason too.
     */
    pullRequests: z.array(pullRequestSchema).optional(),
  }),
  indexes: [
    {
      // Quest reminders (#Q3893): one query for every quest due, across all
      // projects, so the index leads with `reminderNextAt`.
      name: "quests_reminders_due_idx",
      columns: ["reminderNextAt"],
      where: {
        deletedAt: { isNull: true },
        completedAt: { isNull: true },
        shelvedAt: { isNull: true },
        // An assigned todo quest may carry a reminder too (#E196).
        acceptedBy: { isNotNull: true },
        reminderInterval: { isNotNull: true },
      },
    },
    {
      // Dated holds (#Q4408): the hourly sweep reads the holds that are due,
      // across all projects, so the index leads with `heldUntil`.
      name: "quests_holds_due_idx",
      columns: ["heldUntil"],
      where: {
        deletedAt: { isNull: true },
        heldAt: { isNotNull: true },
        heldUntil: { isNotNull: true },
      },
    },
    // The few quests whose `history` a report or the nightly flow snapshot
    // reads (#Q5953). `deletedAt` is a column for SQLite's planner: with
    // fewer equalities to bind than the index below, it never takes this one
    // (see `quests_open_idx`). It does so only once it has statistics, which
    // the ORM gives it at start, every hour and on stop (#Q6063). `id` last:
    // those reads are paged by it.
    {
      name: "quests_history_held_idx",
      columns: ["projectId", "deletedAt", "id"],
      where: questHistoryEvents.held,
    },
    {
      name: "quests_history_flow_idx",
      columns: ["projectId", "deletedAt", "id"],
      where: questHistoryEvents.flow,
    },
    {
      columns: ["projectId", "deletedAt"],
    },
    {
      columns: ["projectId", "shortId"],
      unique: true,
    },
    {
      columns: ["acceptedBy"],
    },
    {
      // A job's steps (#Q4433): one read for one job, or for a list of them.
      columns: ["projectId", "workedByJobId"],
    },
    {
      columns: ["completedBy"],
    },
    {
      columns: ["releaseId"],
    },
    /**
     * `FeedbackController.listFeedback` (and other `feedbackWith` reads)
     * includes `linkedQuests` (`quests.feedback_id = feedback.id`, ordered by
     * `created_at`). Without an index, SQLite evaluates the correlated
     * subquery as a full table scan of `quests` per feedback row (#Q4981).
     * Partial on `feedbackId IS NOT NULL` because most quests are not linked
     * to feedback.
     */
    {
      name: "quests_feedback_id_idx",
      columns: ["feedbackId"],
      where: {
        feedbackId: { isNotNull: true },
      },
    },
    /**
     * The epic rollup groups by this column and `ReleaseContentService`
     * filters on it through `inArray`; without an index both are a full
     * scan of `quests`.
     */
    {
      columns: ["epicId"],
    },
    /**
     * The activity feed's window scan (`ProjectActivityService.questEvents`).
     *
     * `(projectId, deletedAt)` above cannot serve it: it narrows to the
     * project and then every live quest is read to find the handful whose
     * `updatedAt` moved. That was 1,934 rows on production for a window
     * that usually matches single digits, and since the feed is now the
     * project's landing page it runs on every visit rather than
     * occasionally.
     */
    {
      columns: ["projectId", "updatedAt"],
    },
    /**
     * What is still OPEN, and nothing else.
     *
     * `OpenQuestScope` asks every surface's version of "how many quests are
     * open here": the sidebar badge, the dashboard's Active Quests tile, its
     * rail, and Home's Open column. `(projectId, deletedAt)` above gets the
     * planner to "not deleted, in this project" and stops, so
     * `completed_at IS NULL`, `shelved_at IS NULL` and `draft_at IS NULL` are
     * each evaluated against every non-deleted quest in the project: 2,685
     * rows read on production to produce a number about 354 of them.
     *
     * This index holds only the open rows, so the count seeks into something
     * containing nothing else, and every column the statement names is in
     * it, so the count never reaches the table at all.
     *
     * ⚠️ **The 7.6x today is not the point.** A partial index on the open
     * predicate does not grow as work is completed, so the count stops
     * tracking everything ever done and starts tracking what is still open,
     * which is what the number means.
     *
     * ⚠️ **The four null columns are in the column list AND in the `where`,
     * and the redundancy is what makes the planner pick this index.** They
     * are constant in every entry it holds, so as columns they carry no
     * information - but SQLite scores a candidate index by how many equality
     * constraints it can bind, an `IS NULL` counts as one, and a
     * `(project_id, epic_id)` index with the null columns in its `where`
     * alone bound exactly one while `quests_project_id_deleted_at_idx` binds
     * two. `EXPLAIN QUERY PLAN` chose that older index every time, and the
     * partial index sat unused. Spelling the four out binds five, and the
     * index is covering, which is what the plan says
     * (`test/open-quest-index.spec.ts`).
     *
     * ⚠️ The four terms in `where` are spelled exactly as `OpenQuestScope`
     * spells them, as top-level conjuncts, and as a where-object (#Q2674) so
     * they compile the way that scope's own where-object does. SQLite uses a
     * partial index only when it can prove the query's `WHERE` implies the
     * index's, and an identical conjunct is the case it supports. A fifth
     * term added to that scope without being added here is harmless;
     * changing one of these four without changing the scope silently retires
     * the index.
     */
    {
      columns: [
        "projectId",
        "deletedAt",
        "completedAt",
        "shelvedAt",
        "draftAt",
      ],
      name: "quests_open_idx",
      where: {
        deletedAt: { isNull: true },
        completedAt: { isNull: true },
        shelvedAt: { isNull: true },
        draftAt: { isNull: true },
      },
    },
  ],
});

export type Quest = Infer<typeof quests.schema>;
export type QuestUpdate = Infer<typeof quests.updateSchema>;
export type QuestInsert = Infer<typeof quests.insertSchema>;

export type ReminderInterval = NonNullable<Quest["reminderInterval"]>;

/**
 * Cadence presets exposed by the API/UI. Single source of truth — both
 * the controller (computing `reminderNextAt`) and the nightly sweep
 * (advancing `reminderNextAt`) read from this map.
 */
const DAY_MS = 24 * 60 * 60 * 1000;
export const REMINDER_INTERVAL_MS: Record<ReminderInterval, number> = {
  daily: DAY_MS,
  weekly: 7 * DAY_MS,
  monthly: 30 * DAY_MS,
};

export const REMINDER_INTERVAL_VALUES = ["daily", "weekly", "monthly"] as const;

/**
 * Normalize a tag list: trim, lowercase, dedupe (preserve first occurrence
 * order), drop empties. Single source of truth so the API, MCP, and any
 * future seed paths agree on what gets persisted.
 */
export const normalizeQuestTags = (raw: readonly string[]): string[] => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw_ of raw) {
    const v = raw_.trim().toLowerCase();
    if (!v || seen.has(v)) continue;
    seen.add(v);
    out.push(v);
  }
  return out;
};
