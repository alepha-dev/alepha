import { z } from "alepha";

import { capabilityKeySchema } from "../../api/schemas/capabilityKeySchema.ts";
import { projectActivityRowSchema } from "../../api/schemas/projectActivityRowSchema.ts";
import { epicStatusSchema } from "./epicStatusSchema.ts";
import { prioritySchema } from "./prioritySchema.ts";
import { projectInfoMemberSchema } from "./projectInfoMemberSchema.ts";
import { projectParamsSchema } from "./projectParamsSchema.ts";
import { writtenByBotSchema } from "./writtenByBotSchema.ts";

// -----------------------------------------------------------------------------
// Shared sub-schemas
// -----------------------------------------------------------------------------

/**
 * Quest reference for orientation tools (project_info / project_context).
 * Carries enough for the agent to decide whether to drill down with
 * `quest_get`, but not the description body or objectives.
 */
const questOrientationRefSchema = z.object({
  id: z.integer(),
  shortId: z.integer(),
  title: z.string(),
  area: z.string(),
  priority: prioritySchema,
  /**
   * `false` on a quest assigned to the caller that nobody started yet: it is
   * planned work, not work in progress (#E196).
   */
  started: z.boolean().optional(),
});

// -----------------------------------------------------------------------------
// project_list
// -----------------------------------------------------------------------------

/**
 * A rank as a list row names it: the stored key and what a person reads.
 *
 * The key is what everything else addresses; the name is what the project's
 * owner called it, and for a rank somebody created the key is opaque
 * (`r1x9k2`), so a row showing only one of the two is showing the wrong one.
 */
const rankRefSchema = z.object({
  key: z.text(),
  name: z.text(),
});

export const projectListResultSchema = z.object({
  projects: z.array(
    z.object({
      id: z.integer(),
      title: z.string(),
      /**
       * The caller's rank in this project.
       *
       * ⚠️ The rank, not the permission set. A set per row would be one
       * definitions read per project; `project_get` and `project_context`
       * carry the full set for the ONE project they are about, which is
       * where an agent asks "may I do this".
       *
       * Absent when `ProjectTools` has no rank to name: a project with no
       * organization, a caller with no membership row (an admin reading
       * through the role), or no signed-in `me`.
       */
      rank: rankRefSchema.optional(),
      /**
       * When an owner archived the project (#Q2601), absent while it is
       * live. Archived projects stay listed so an agent can still reach
       * them; the UI hides them from its quick surfaces only.
       */
      archivedAt: z.datetime().optional(),
    }),
  ),
});

// -----------------------------------------------------------------------------
// project_info
// -----------------------------------------------------------------------------

export const projectInfoParamsSchema = projectParamsSchema;

export const projectInfoResultSchema = z.object({
  id: z.integer(),
  title: z.string(),
  areas: z.array(
    z.object({
      name: z.string(),
      description: z.string(),
    }),
  ),
  createdAt: z.datetime(),
  activeQuests: z.array(questOrientationRefSchema),
  /**
   * The project's members (#E196): who a quest can be assigned to, by the
   * handle `quest_assign` and `quest_create`'s `assignee` take.
   */
  members: z.array(projectInfoMemberSchema),
  /**
   * The caller's rank in this project.
   */
  rank: rankRefSchema.optional(),
  /**
   * What the caller may actually do here: the effective set, already narrowed
   * by their rank and by which capabilities this project has.
   *
   * ⚠️ It replaced `isOwner`, and the reason is what an agent can act on. A
   * boolean says nothing about whether `release_create` will work; this says
   * exactly that, before the call rather than after a 403. `["*"]` is the
   * owner - listing an owner permission by permission would leave them behind
   * every time a new one is declared.
   */
  permissions: z.array(z.text()) /**
   * `true` when the caller's rank here grants reads only, as Viewer does: every write tool will be refused in this project,
   * with "read-only in this project". Plan around it rather than trying.
   * One account can be admin in one project and read-only in another, so
   * the tool list itself is not narrowed.
   */,
  readOnly: z.boolean(),
});

// -----------------------------------------------------------------------------
// project_context
//
// One-shot orientation tool: returns everything an AI agent needs to
// situate itself in a project without follow-up `folio_list` / `quest_get`
// round-trips. Bounded to ~2K tokens.
// -----------------------------------------------------------------------------

export const projectContextParamsSchema = projectParamsSchema;

/**
 * Folio entry in the orientation index.
 *
 * - `id` (uuid) is intentionally omitted to save tokens — agents reference
 *   folios by `shortId` + project for any follow-up call.
 * - `summary` is the agent-facing one-liner an author gave the folio;
 *   web-created folios may leave it empty.
 */
const folioIndexEntrySchema = z.object({
  shortId: z.integer(),
  title: z.string(),
  /**
   * `text` (Markdown), `table` or `calendar` (typed rows, read with the row
   * tools) or `file` (a stored file), so an agent knows which one it is before opening it.
   */
  type: z.enum(["text", "table", "calendar", "file"]),
  updatedAt: z.string(),
  summary: z.string().optional(),
  /**
   * The per-project number of the epic the folio is filed under, absent
   * when it has none. Just the number: the `epics` index in the same
   * payload carries the title and status, so repeating them here would
   * only cost tokens.
   */
  epicNumber: z.integer().optional(),
});

export const projectContextResultSchema = z.object({
  id: z.integer(),
  title: z.string(),
  /**
   * What this project is: the capabilities it has turned on, and the options
   * inside each.
   *
   * ⚠️ **Read this before anything else, because it says which of the
   * sections below exist at all.** A section a disabled capability owns is
   * OMITTED rather than emptied, deliberately: `epics: []` on a project that
   * has no Work reads as "there are no epics yet", which is a different and
   * wrong answer. Absent means "this project does not do that".
   */
  capabilities: z.array(
    z.object({
      key: capabilityKeySchema,
      options: z.record(z.text(), z.boolean()),
    }),
  ),
  /**
   * The parts of the system a quest belongs to. **Work's**, so absent when
   * the project has no Work - a quest carries an area, and an error forwards
   * into one.
   */
  areas: z
    .array(
      z.object({
        name: z.string(),
        description: z.string(),
      }),
    )
    .optional(),
  createdAt: z.datetime(),
  /**
   * Quests the calling user has accepted and not yet completed. Matches the
   * `project_info` semantic — "what is the user currently working on" — so
   * agents pick up the same signal humans see in the project board.
   */
  activeQuests: z.array(questOrientationRefSchema).optional(),
  /**
   * The project's epic index — every epic, whatever its status (this
   * is never gated, same as an epic's own view of itself). Kept to number,
   * title, status, questCount and completed deliberately: this is paid for
   * on every `project_context` call, and its whole job is to make a parked
   * subject legible in one round-trip, not to replace `epic_list` /
   * `epic_get`. Without it, a project with thirteen quests parked under one
   * epic shows up as thirteen unrelated quests, with no signal they are one
   * subject. `completed` joined the four in epic #31: without it "draft,
   * 9 specified" and "draft, 9 shipped" read the same, and epic #27 was
   * the second for a day before anyone noticed.
   */
  epics: z
    .array(
      z.object({
        number: z.integer(),
        title: z.string(),
        status: epicStatusSchema,
        questCount: z.integer(),
        completed: z
          .integer()
          .describe(
            "How many of questCount are completed. Equal to questCount on an epic whose work is done, whatever its status says.",
          ),
      }),
    )
    .optional(),
  /**
   * The releases not published in this project, drafts included and marked,
   * by number ascending.
   *
   * Published ones are omitted: this index exists so an agent opens a session
   * already knowing what `0.28.0` is meant to contain, and a shipped release
   * is not something to plan into. `release_list` returns all of them.
   *
   * Several open at once is the normal state, not a warning sign.
   */
  openReleases: z
    .array(
      z.object({
        tag: z.string().optional(),
        title: z.string(),
        targetDate: z.datetime().optional(),
        completed: z.integer(),
        total: z.integer(),
        /**
         * True on the ONE release (if any) a quest completed without a
         * release of its own lands in, and an epic begun without one takes.
         *
         * A plain boolean rather than `defaultSince`: this projection is
         * deliberately narrow, and orientation needs the answer rather than
         * the date. `release_list` and `release_get` carry the timestamp.
         */
        default: z.boolean().optional(),
        /**
         * True on a draft release (#Q6382): planned for later, and nothing in
         * it can be marked ready or accepted until it is opened.
         */
        draft: z.boolean().optional(),
      }),
    )
    .optional(),
  /**
   * The calling user's folios in this project, newest-updated first. Bodies
   * are intentionally omitted — call `folio_get` only after deciding what's
   * relevant from this index.
   */
  folios: z
    .object({
      /**
       * Number of entries returned (≤ 30).
       */
      shown: z.integer(),
      /**
       * `true` if the index was capped at the limit — the agent should call
       * `folio_list` with a higher `limit` to see the rest.
       */
      capped: z.boolean(),
      items: z.array(folioIndexEntrySchema),
    })
    .optional(),
  /**
   * Full content of pinned folios — the project's CLAUDE.md / AGENTS.md
   * equivalent. Returned in `(pinned DESC, updatedAt DESC)` order; the
   * sum of `content` lengths is capped (see `pinnedFoliosTruncated`).
   * Protected (encrypted) folios are excluded since their content is
   * opaque ciphertext.
   */
  pinnedFolios: z
    .array(
      z.object({
        id: z.uuid(),
        shortId: z.integer(),
        title: z.string(),
        content: z.string(),
        /**
         * When set, the folio's content exceeded the per-call cap and was
         * truncated to this many characters. Renderers may show a
         * "truncated" badge so the agent knows to `folio_get` for the rest.
         */
        truncatedAt: z.integer().optional(),
      }),
    )
    .optional(),
  /**
   * `true` if the total pinned content exceeded the cap and at least one
   * pinned folio was dropped from the response. The agent can fall back
   * to `folio_get` on the dropped ones, or the user can unpin some.
   *
   * Absent with `pinnedFolios`, which belongs to Knowledge.
   */
  pinnedFoliosTruncated: z.boolean().optional(),
  /**
   * The caller's rank in this project.
   */
  rank: rankRefSchema.optional(),
  /**
   * What the caller may actually do here. See `projectInfoResultSchema` for
   * why this replaced `isOwner`.
   */
  permissions: z.array(z.text()),
  /**
   * `true` when the caller's rank here grants reads only, as Viewer does: every write tool will be refused in this project,
   * with "read-only in this project". Plan around it rather than trying.
   * One account can be admin in one project and read-only in another, so
   * the tool list itself is not narrowed.
   */
  readOnly: z.boolean(),
  /**
   * ISO 639-1 code (e.g. "fr", "ja") the owner picked as the preferred
   * language for AI-generated content. When set, agents should write
   * quest titles, descriptions and folio bodies in this language
   * unless the user explicitly asks for another. Absent = no
   * preference; fall back to the conversation language.
   */
  preferredLanguage: z.string().optional(),
});

// -----------------------------------------------------------------------------
// project_activity
// -----------------------------------------------------------------------------

export const projectReportParamsSchema = projectParamsSchema.extend({
  section: z
    .string()
    .default("overview")
    .describe(
      "Which report: `overview` (every enabled capability, the place to start), `flow` (quests completed, cycle and lead time, open and slow work), `releases` (progress, epics), `feedback` (received, answered, shipped), `agents` (jobs, tokens, results), `delivery` (deploys, errors), `quality` (coverage, tests), `build` (bundle sizes, verify durations) or `folios` (written, revised, unlinked).",
    ),
  days: z
    .integer()
    .min(1)
    .max(400)
    .default(30)
    .describe("The period: the last N days, 30 by default. 7 for a weekly."),
});

export const projectReportResultSchema = z.object({
  section: z.string(),
  from: z.string(),
  to: z.string(),
  /**
   * The figures the tab draws, keys as the tab reads them.
   */
  report: z.record(z.string(), z.any()),
});

export const projectActivityParamsSchema = projectParamsSchema.extend({
  since: z
    .datetime()
    .describe(
      "Return everything that happened strictly after this instant. Pass the `until` of your previous call, or the time your last session ended. There is no window limit any more: this reads an indexed event table rather than deriving events from six range scans, so a `since` of any age is answered directly. What bounds how far back you can see is retention, not the query.",
    ),
  // 100, the action's own page cap (`pageQuerySchema.size`): 200 here was
  // refused by the action it calls (#Q3964).
  limit: z
    .integer()
    .min(1)
    .max(100)
    .describe(
      "Maximum events to return (default and maximum: 100). For more, pass the `until` of the answer as the next call's `since`.",
    )
    .optional(),
  includeOwn: z
    .boolean()
    .describe(
      'Include events you performed yourself. Off by default: the question this answers is what OTHERS did, and your own writes are noise. For a bot, "own" is what that bot did, from any of its jobs: what the member it works for did, and what their other bots did, is shown. For anyone else (a member, or their own agent on their API key), "own" is what the account did without a bot: what its bots did is shown, each event naming its `bot`.',
    )
    .optional(),
});

/**
 * One recorded event, as `project_activity` reports it.
 *
 * Derived from the API row so the tool and the Activity page cannot describe
 * the same row differently, plus `summary`: a phrase already readable without
 * decoding `type` and `action` against each other.
 */
const projectActivityEventSchema = projectActivityRowSchema
  .omit({
    id: true,
    metadata: true,
    resourceType: true,
    delegate: true,
    bot: true,
  })
  .extend({
    bot: writtenByBotSchema.optional(),
    summary: z
      .string()
      .describe(
        "One short phrase describing the event, e.g. `completed quest #208`.",
      ),
  });

export const projectActivityResultSchema = z.object({
  events: z
    .array(projectActivityEventSchema)
    .describe("Matching events, OLDEST first, so the last one is the newest."),
  truncated: z
    .boolean()
    .describe(
      "True when more events matched than `limit` allowed. Call again with `since` set to `until`.",
    ),
  since: z.datetime().describe("The lower bound actually used."),
  until: z
    .datetime()
    .describe(
      "The stamp of the last event read, to pass as the next call's `since`. Equals `since` when nothing matched, so the cursor never moves backwards over events you have not seen.",
    ),
});

/**
 * `project_merge` (#E94, #Q2783): the two projects, by id, and whether to
 * write. A dry run unless `dryRun` is false.
 */
export const projectMergeParamsSchema = z.object({
  source: z
    .integer()
    .describe("Project ID to merge FROM. It is left empty, to be archived."),
  target: z.integer().describe("Project ID to merge INTO. It keeps its own."),
  dryRun: z
    .boolean()
    .optional()
    .describe(
      "Defaults to true: answer the plan and write nothing. Pass false to apply it, in one atomic batch.",
    ),
});
