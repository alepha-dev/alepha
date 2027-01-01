import { type Infer, z } from "alepha";
import { organizations } from "alepha/api/organizations";
import { $entity, db } from "alepha/orm";

import { codeProviderSchema } from "../schemas/codeProviderSchema.ts";
import { JOB_MERGE_POLICIES } from "../schemas/jobMergePolicy.ts";
import { KANBAN_CARD_STYLES } from "../schemas/kanbanCardStyle.ts";
import { kanbanColumnConfigSchema } from "../schemas/kanbanColumnSchema.ts";
import { paletteColorSchema } from "../schemas/paletteColorSchema.ts";
import { REVIEW_POLICIES } from "../schemas/reviewPolicy.ts";

export const projects = $entity({
  name: "projects",
  schema: z.object({
    id: db.primaryKey(z.integer()),
    createdAt: db.createdAt(),
    updatedAt: db.updatedAt(),
    deletedAt: db.deletedAt(),
    title: z.string().min(3).max(24),
    /**
     * URL identity. Derived from `title` on create and on every rename by
     * `ProjectSlugService`, and unique across the whole instance because the
     * slug is a **root-level** path segment (`/demo/quests/19`).
     *
     * Declared `.optional()` with NO `db.default(...)` on purpose: a column
     * DEFAULT triggers the SQLite `projects` table rebuild that cascade-wipes
     * members, quests, releases, folios and feedback. See AGENTS.md
     * "Migration safety on SQLite". Optional is a physical-column fact only —
     * the backfill fills every live row and every write path sets it, so
     * readers may treat it as present.
     *
     * ⚠️ The charset rule lives on `projectTitleSchema`, applied by the
     * controller on write. It is deliberately NOT on `title` above: the
     * entity schema also decodes rows on READ, so tightening it there would
     * make every pre-existing title that violates the new rule fail to
     * decode — the same failure mode as the 2026-08-05 JSON-key incident.
     *
     * Cleared on soft-delete so a deleted project stops holding its name
     * hostage — SQLite treats NULLs as distinct in a UNIQUE index.
     */
    slug: z.string().optional(),
    createdBy: z.uuid(),
    organizationId: db.ref(z.uuid().optional(), () => organizations.cols.id, {
      onDelete: "restrict",
    }),
    icon: z.uuid().optional(),
    /**
     * ISO 639-1 code (e.g. "en", "fr", "ja") the project owner picks as
     * the preferred language for AI-generated content. Does NOT affect
     * the UI (that stays under each user's control) — it is surfaced via
     * `project_context` so AI agents create quests / folios in this
     * language without the user having to repeat "in French" every turn.
     * `null`/absent means no preference; agents fall back to their
     * default behavior (typically English).
     */
    preferredLanguage: z.string().optional(),
    /**
     * The repository this project's commits live in, as a full URL
     * (`https://github.com/alepha-dev/alepha`), on its forge (#Q4217). Set
     * it and a quest's commit shas and an agent job's prompt point at it;
     * leave it and the shas render as plain text.
     *
     * ⚠️ Deliberately permissive here and constrained on the way in, the same
     * split `title` uses: `projectRepositoryUrlSchema` is what refuses a bare
     * `owner/repo`, a query string or a trailing slash, and it runs on write
     * only. A stored value must always load.
     *
     * One URL rather than a slug and a provider, because one project is one
     * repository (2026-08-29); the forge is read from the host
     * (`repositoryForge.ts`). `quests.commits[].repo` stays stored and
     * accepted, but the link is built from this alone.
     */
    /**
     * The project's jobs frozen (#Q4917, the prompts' pause of #Q4277
     * until then): freezing cancelled every job no machine had
     * picked up (#Q6539), and until it is cleared nothing starts a job but a member's own run (a prompt's
     * trigger, the pull request lander, a job's chain all refused). A
     * running job is left to finish.
     */
    jobsFrozenAt: z.string().optional(),
    repositoryUrl: z.string().max(200).optional(),
    /**
     * The forge of the connected repository (#E208), written with
     * `repositoryUrl` on connect: a self-hosted GitLab's host says nothing,
     * so the links are built from this when it is set
     * (`repositoryForge.ts`). Absent, the forge is read from the host.
     */
    repositoryProvider: codeProviderSchema.meta({ mode: "text" }).optional(),
    /**
     * The agent account a run takes when it names none (#Q4636), kept beside
     * the account's own default mark for #Q4879's rule
     * (`AgentJobService.hasZeroAccounts`). No foreign key: a removed account
     * simply stops being usable.
     */
    defaultAgentAccountId: z.uuid().optional(),
    /**
     * A host-signed-in agent as the project's default (#Q4914): an agent id
     * (`claude`, `copilot`, `antigravity`) a run takes on its host's own
     * sign-in, `<Agent> (host)`, when it names neither an account nor an
     * agent. It wins over `defaultAgentAccountId` wherever a host agent can
     * run; setting an account as the default clears it, while setting it
     * keeps the account id for what runs on accounts only (bots).
     */
    defaultAgent: z.string().max(32).optional(),
    /**
     * Retired (#E274): a run that names no machine follows each machine's
     * New runs (`machine_projects.new_runs`), which the upgrade set from
     * this column. Nothing reads or writes it any more; it stays so that a
     * rolling deploy's older replica still finds it.
     */
    defaultMachineId: z.uuid().optional(),
    defaultDeployMachineId: z.uuid().optional(),
    /**
     * Retired (#E274): CI follows each machine's New runs, Auto before
     * Spare, and the upgrade set this machine Auto. Nothing reads or writes
     * it any more.
     */
    defaultCiMachineId: z.uuid().optional(),
    /**
     * Errors retention window, in days. A daily purge cron deletes `open`
     * errors whose `lastSeenAt` is older than this many days (resolved and
     * `quest:`-forwarded errors are kept as audit trail). `null`/absent
     * means fall back to the global 30-day default.
     *
     * NB: declared as `z.optional` with NO `db.default(...)` ON PURPOSE.
     * Adding a Drizzle column DEFAULT triggers a `projects` table rebuild
     * on SQLite (`DROP TABLE projects`) which cascade-wipes child rows — see
     * AGENTS.md "Migration safety on SQLite". An optional, default-less column
     * generates a plain additive `ALTER TABLE ADD COLUMN`, which is safe on SQLite.
     * The 30-day fallback lives in the purge cron (`project.retentionDays
     * ?? 30`), not in the column DEFAULT.
     */
    retentionDays: z.integer().min(1).max(3_650).optional(),
    /**
     * The coverage the project aims for, in percent, drawn as a line on the
     * Delivery tab (#Q3010). Absent means no target.
     *
     * A plain column rather than a capability option because options are
     * booleans. Optional with no `db.default(...)`, for the reason above.
     */
    coverageTarget: z.integer().min(0).max(100).optional(),
    /**
     * Whether a server error group is trusted on arrival (#Q4257), so agents
     * read it at once; off, it waits for a member's trust like a browser
     * one. Absent means on, the default: the stricter setting is opt-in, for
     * a project that wants a member's say on everything an agent reads. It
     * decides new groups only: turning it off un-trusts nothing.
     *
     * A column rather than a capability option because options default to
     * off. Optional with no `db.default(...)`, for the reason above.
     */
    trustServerErrors: z.boolean().optional(),
    /**
     * Hours of silence after a linked fix quest goes live across every
     * reporting instance before Lore auto-resolves the error (#Q5388).
     * `0` disables auto-resolve; `null`/absent uses the 24-hour default.
     *
     * Optional with no `db.default(...)`, for the SQLite migration safety reason
     * documented on `retentionDays` above.
     */
    errorAutoResolveHours: z.integer().min(0).max(720).optional(),
    /**
     * Whether Lore lands the project's landing branches on its own (#Q4690,
     * narrowed by #Q5781): `lore` once the wait runs out, `review` only on
     * Land now. Absent is `lore`, the default (`JOB_MERGE_POLICY_DEFAULT`).
     * Optional with no `db.default(...)`, for the reason above.
     */
    jobMergePolicy: z
      .enum(JOB_MERGE_POLICIES)
      .meta({ mode: "text" })
      .optional(),
    /**
     * Quest Flow review policy (#E241, #Q5712): `none` (default, Solo/AI Fast
     * Lane: `in_progress -> landing`), `always` (`in_progress -> review`), or
     * `risk` (routes risky changes to `review`). Optional with no `db.default`,
     * so the migration is a plain additive `ALTER TABLE ADD COLUMN`.
     */
    reviewPolicy: z.enum(REVIEW_POLICIES).meta({ mode: "text" }).optional(),
    /**
     * When the lander's wait runs out (#Q5101): set by a new readiness edge
     * of a job pull request (a write job's end, a new head sha, a batch's
     * end with ready pull requests left), five minutes ahead, and cleared
     * by the run that claims it. Persisted so a restart or another isolate
     * keeps the wait, and so a sweep can tell a wait from none.
     */
    landingDueAt: z.string().optional(),
    /**
     * What the last landing run was started on (#Q6824): a hash of the
     * default branch's tip, the waiting branches' tips and their quests, or
     * `unread` when the repository did not say. While what waits still reads
     * the same, no landing run starts on its own. A mark before the hash
     * says its run died and is owed one more try, had it, or was refused
     * (`Lander.STATE_RETRY` and its siblings, #Q6854). Cleared when a wait
     * is armed, and once nothing waits. Optional with no `db.default(...)`, for
     * the reason above.
     */
    landingState: z.string().optional(),
    /**
     * The Kanban board's configurable column NAMES, in order. The board is
     * always there with Work. Capped at 5 by the
     * controller. Default is a single "In Progress" lane so existing
     * accepted quests keep a coherent column to live in.
     *
     * Deliberately still a bare `string[]`. Quest #1227 needed each column
     * to carry a lifecycle state and #1228 needed a WIP limit, and both
     * live in `kanbanColumnConfig` below rather than turning this into an
     * array of objects — see that field for why.
     */
    kanbanColumns: db.default(
      z.array(z.string().min(1).max(24)).min(1).max(5),
      ["In Progress"],
    ),
    /**
     * Per-column settings, keyed by column name: which lifecycle state the
     * column collapses to, and its WIP limit.
     *
     * Absent, or absent for a given column, reproduces exactly the board
     * that existed before this column: `New | <every configured column,
     * accepted> | Completed`.
     *
     * NB: `z.optional` with NO `db.default(...)`, like `retentionDays` and
     * `tagColors` — a column DEFAULT triggers
     * the `projects` table rebuild that cascade-wipes children on SQLite.
     */
    kanbanColumnConfig: kanbanColumnConfigSchema.optional(),
    /**
     * How the board draws its cards, the same for every member (#Q6608).
     * Absent means `compact`. Optional with no `db.default(...)`, for the
     * reason above.
     */
    kanbanCardStyle: z
      .enum(KANBAN_CARD_STYLES)
      .meta({ mode: "text" })
      .optional(),
    /**
     * Colour token per quest tag, e.g. `{ "bug": "red", "chore": "slate" }`.
     * A tag with no entry renders neutral.
     *
     * Stored here rather than in a `tags` table because tags have no table:
     * `quests.tags` is a denormalized `string[]` with no identity of its
     * own, so a table would exist purely to hold a colour and would need a
     * rename path, a delete path and a backfill to earn it. A map on the
     * project is the smaller thing that answers the actual question, and an
     * entry for a tag nobody uses any more is inert rather than wrong.
     *
     * A hash of the tag name was rejected: it needs no storage, but the
     * moment anyone wants to change one colour it becomes a migration, and
     * the palette and its picker already exist for `areas.color`.
     *
     * NB: `z.optional` with NO `db.default(...)`, like `retentionDays`
     * above — a column DEFAULT triggers the `projects`
     * table rebuild that cascade-wipes children on SQLite.
     */
    tagColors: z.record(z.text(), paletteColorSchema).optional(),
    /**
     * When an owner archived the project (#Q2601), absent while it is live.
     *
     * An archived project leaves the quick surfaces (the switcher, Spotlight,
     * Home) and stays in My projects with an Archived badge. It is read-only
     * since #Q4051 (`ProjectArchiveGuard`): reads answer, writes are refused
     * but unarchiving and deleting. Members, ranks and sigils are untouched.
     *
     * NB: `z.optional` with NO `db.default(...)`, like `tagColors` above: a
     * column DEFAULT triggers the `projects` table rebuild that
     * cascade-wipes children on SQLite.
     */
    archivedAt: z.datetime().optional(),
  }),
  indexes: [
    {
      columns: ["createdBy"],
    },
    {
      columns: ["slug"],
      unique: true,
    },
  ],
});

export type Project = Infer<typeof projects.schema>;
