import { projects } from "@lore/core/schemas";
import { type Infer, z } from "alepha";
import { $entity, db } from "alepha/orm";

import { releaseChangelogGroupSchema } from "../schemas/releaseChangelogGroupSchema.ts";

/**
 * A named goal that holds the epics and quests due to ship in it.
 *
 * **Three states, and no `status` column.** `released` is `releasedAt IS NOT
 * NULL`, `draft` is `draftAt IS NOT NULL` (#Q6382), and `open` is neither. A
 * status column would let a row claim to be open while carrying a release
 * date, a bug that cannot exist if the column does not; `quests` already works
 * this way with `acceptedAt` / `completedAt` / `shelvedAt` / `draftAt`.
 *
 * **`defaultSince` is NOT a state.** A default release is open: it is the
 * project's intake point for finished work nobody filed anywhere, and a draft
 * that becomes the default opens in the same statement. `releaseState.ts`
 * reads the three.
 *
 * **A hotfix is not a state.** It is a new release: `0.28.1` created beside
 * `1.0.0`, quests attached, published, and `1.0.0` untouched. That is why
 * nothing here pauses and why N releases are open at once.
 *
 * ⚠️ `releases` is a RECYCLED table name. A table called `releases` existed
 * until 2026-08-05 and meant a *deploy*: created in
 * `20260803133023_tearful_drax`, renamed to `deployments` in
 * `20260805145510_lively_payback`. Migration history therefore contains two
 * unrelated `releases`; the one this entity maps to is the former
 * `milestones` table, renamed in the Lore Release epic.
 */
export const releases = $entity({
  name: "releases",
  schema: z.object({
    id: db.primaryKey(z.integer()),
    createdAt: db.createdAt(),
    updatedAt: db.updatedAt(),
    projectId: db.ref(z.integer(), () => projects.cols.id, {
      onDelete: "cascade",
    }),
    /**
     * Per-project sequence. The internal reference, and the sort key on the
     * way out of the database: `listReleases` orders by this, **never by
     * `tag`**, because semver does not sort as text and `0.10.0` would come
     * before `0.9.0`.
     *
     * ⚠️ It is creation order, not version order, and the two disagree the
     * moment a release is planned ahead of one that ships sooner. The UI
     * therefore does NOT sort on it: both release tables parse the tag
     * (`api/releaseOrder.ts`) and keep this
     * only as a tiebreak. See quest #1640.
     */
    number: z.integer().min(1),
    /**
     * `"0.28.0"`, `"demo-1"`. The release's identity, its URL segment, and the
     * future join key to `artifacts.tag`.
     *
     * ⚠️ Nullable at the column and REQUIRED in the create schema. Declaring
     * it `NOT NULL` would force a column `DEFAULT` (SQLite's
     * `ADD COLUMN NOT NULL` demands one), and the rule here is that
     * constraints live on the way in. Deliberately permissive at 100 too: the
     * real bound is `RELEASE_TAG_MAX_LENGTH` (64) on the way in. See
     * `releaseTagSchema.ts` for why tightening a column later is the hazard.
     */
    tag: z.string().max(100).optional(),
    /**
     * Kept separate from `tag` on purpose. The tag is the join key to
     * artifacts; a typo in a display name must not silently break that link.
     */
    title: z.string().min(1).max(100),
    description: db.default(z.string().meta({ size: "rich" }), ""),
    /**
     * When this release is *meant* to ship. An estimate and nothing more:
     * nothing enforces it and no cron reads it. That is the whole difference
     * from the auto-close deadline the milestone recorder carried.
     */
    targetDate: z.datetime().optional(),
    /**
     * Null means not published. Publishing is a one-way door: it stamps this, freezes
     * `changelog` and the four counts below, and `updateRelease` / attach /
     * detach all refuse afterwards. There is no way back (#Q3836).
     */
    releasedAt: z.datetime().optional(),
    /**
     * Set while the release is a DRAFT (#Q6382): planned for later, it holds
     * only draft epics and quests, none of which can be marked ready or
     * accepted, and it cannot be published. What it refuses is
     * `ReleaseDraftService`'s; null is an open release, or a published one.
     *
     * Never set beside `releasedAt` or `defaultSince`: publishing refuses a
     * draft, and `DefaultReleaseService.set` clears this as it sets the
     * default.
     *
     * Optional with NO `db.default`, so the migration is a plain additive
     * `ALTER TABLE ADD COLUMN` and every existing release stays open.
     */
    draftAt: z.datetime().optional(),
    /**
     * When this release became the project's DEFAULT: where a completed quest
     * that names no release, and inherits none from its epic, lands. Null for
     * every other release, and zero defaults is a normal, supported state.
     *
     * ⚠️ Not a state. A default release is open, and `releaseState.ts` has no
     * value for it. This is orthogonal to
     * `releasedAt` the way `projects.defaultEnv` is orthogonal to what
     * environments exist: it says which one a bare reference resolves to.
     *
     * ⚠️ **At most one per project, and the index below does NOT enforce it.**
     * A partial `UNIQUE (projectId) WHERE default_since IS NOT NULL` looks
     * like the obvious guard and is a bug: SQLite checks uniqueness per row as
     * an `UPDATE` walks the table, so the single-statement swap in
     * `ReleaseController.setDefaultRelease` transiently holds two default rows
     * and throws depending on row order, with no deferred constraint to fall
     * back on. The invariant is that one statement, not an index.
     *
     * A timestamp rather than a boolean so the UI can say "Default since
     * 8 Sep". Not `defaultedAt`: a participle there reads as a debt in
     * default. `targetDate` above is the precedent for a non-participle date
     * column on this entity.
     *
     * Optional with NO `db.default`, so the migration is a plain additive
     * `ALTER TABLE ADD COLUMN` and never the rebuild that cascade-wipes
     * children on SQLite.
     */
    defaultSince: z.datetime().optional(),
    /**
     * The release that has to be PUBLISHED before a quest of this one can be
     * accepted (#Q6321). One predecessor, of the same project, never closing a
     * cycle (`ReleaseDependencyService`); what it refuses is
     * `ReleaseGateService`'s.
     *
     * Opt-in: nothing is read from version numbers, so a hotfix beside a chain
     * stays free.
     *
     * ⚠️ `SET NULL`: deleting a predecessor unblocks its dependents. Optional
     * with NO `db.default`, so the migration is a plain additive
     * `ALTER TABLE ADD COLUMN`, never a rebuild of a table with children.
     */
    dependsOn: db.ref(z.integer().optional(), () => releases.cols.id, {
      onDelete: "set null",
    }),
    /**
     * Markdown snapshot rendered at publish time. While the release is open
     * the changelog is computed live from its contents.
     */
    changelog: z.string().meta({ size: "rich" }).optional(),
    /**
     * The same changelog in structured form, frozen alongside the markdown.
     *
     * ⚠️ It exists so BOTH projections freeze together. The recorder froze
     * the markdown and recomputed the rows on every read, so a quest edited
     * after the close showed a different title in the page than in the
     * downloadable `.md`. A released release is immutable and renders
     * entirely from its own row, so the rows are stored rather than derived.
     *
     * Optional with NO `db.default`, so the migration is a plain additive
     * `ALTER TABLE ADD COLUMN`.
     */
    changelogGroups: z.array(releaseChangelogGroupSchema).optional(),
    /**
     * The progress rollup, FROZEN at publish and never recomputed after.
     *
     * A released release renders entirely from its own row, with no live
     * query at all. Otherwise completing a quest a month after `0.28.0`
     * shipped would silently rewrite what `0.28.0` shipped — exactly the
     * dishonesty the frozen changelog exists to prevent.
     *
     * ⚠️ **`shelved` sits OUTSIDE `total`**, so the untouched remainder is
     * `total - completed - inProgress` and the four numbers add up to
     * `total + shelved`, not to `total`. `ReleaseContentService.partition`
     * is where that happens: it splits the fetched quests into `quests` and
     * `shelvedQuests`, and `progressOf` counts `total` over the first list
     * alone. The reason is in `releaseResourceSchema`: declined work must
     * not read as work outstanding, and it must not dilute the ratio a
     * release is judged on either.
     *
     * This comment used to say `total - completed - inProgress - shelved`,
     * which is the EPIC convention (`EpicController.computeProgress` counts
     * every quest of the epic, shelved included) and has never been true
     * here. Two sibling rollups with the same field names and different
     * denominators is a trap; both are deliberate, and this is where the
     * release's half is written down.
     *
     * The three in-total buckets are disjoint by construction, so no fifth
     * count is needed: `shelvedAt` is only ever set on a quest still in
     * `todo` status, so it never coexists with `acceptedAt` or `completedAt`,
     * and `inProgress` excludes both of the others.
     */
    completed: z.integer().optional(),
    inProgress: z.integer().optional(),
    shelved: z.integer().optional(),
    total: z.integer().optional(),
  }),
  indexes: [
    { columns: ["projectId"] },
    { columns: ["projectId", "number"], unique: true },
    { columns: ["projectId", "tag"], unique: true },
    /**
     * The activity feed's window scan
     * (`ProjectActivityService.releaseEvents`). `updatedAt` is what the
     * scan filters on; `createdAt` and `releasedAt` are then read off the
     * rows it returns, so neither needs one of its own.
     */
    { columns: ["projectId", "updatedAt"] },
    /**
     * The default-release lookup, run on every quest completion and on every
     * epic Begin.
     *
     * ⚠️ **Non-unique on purpose.** See `defaultSince` above: a partial unique
     * index would throw mid-swap on SQLite. This one is for finding the row,
     * and nothing else.
     */
    { columns: ["projectId", "defaultSince"] },
  ],
});

export type Release = Infer<typeof releases.schema>;
