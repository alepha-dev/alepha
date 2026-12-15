import {
  attachmentPushResultSchema,
  DIAGRAM_CAPABILITY,
  diagramWarningsShape,
  entityRefSchema,
  epicStatusSchema,
  prioritySchema,
  projectParamsSchema,
} from "@lore/core/schemas";
import { z } from "alepha";

import { questLiveCopySchema } from "../../api/schemas/questLiveCopySchema.ts";
import { MAX_QUEST_OBJECTIVES } from "../../api/schemas/questObjectivesLimit.ts";
import { questStatusSchema } from "../../api/schemas/questResourceSchema.ts";
import { questUsageEntrySchema } from "../../api/schemas/questUsageEntrySchema.ts";
import { questUsageInputSchema } from "../../api/schemas/questUsageInputSchema.ts";
import { questUsageTotalSchema } from "../../api/schemas/questUsageTotalSchema.ts";
import { objectiveInputSchema } from "./objectiveInputSchema.ts";
import { objectiveSchema } from "./objectiveSchema.ts";
import {
  pullRequestParamsShape,
  pullRequestRefSchema,
} from "./pullRequestSchemas.ts";
import { questSizeSchema } from "./questSizeSchema.ts";

// -----------------------------------------------------------------------------
// Shared field descriptions
// -----------------------------------------------------------------------------

const PRIORITY_DESCRIPTION =
  "Quest priority. Ordered low → high: optional < low < medium < high. `optional` is below `low`.";
const SIZE_DESCRIPTION =
  "Quest size on a 1-5 t-shirt scale: 1 = XS, 2 = S, 3 = M, 4 = L, 5 = XL. " +
  "A claim about SCOPE, not duration: pick the bucket the work falls into rather than converting an estimate in hours into a number. " +
  "Independent of `priority` (how urgent) and of `estimateMinutes` (how long, when the project practises estimation). " +
  "Defaults to 3 (M) when omitted, which reads as 'nobody sized this'.";

const DUE_DESCRIPTION =
  "Deadline for this quest, as an ISO 8601 datetime. A DATE, not a duration: `estimateMinutes` answers 'how long might this take', this answers 'by when must it be done'. Independent of any release deadline, so a quest can be overdue inside an on-track release.";
const AREA_DESCRIPTION =
  "The part of the system this quest touches — a module, a package, a surface (e.g. 'alepha/orm', '@alepha/ui', 'lore/folios'). Required; every quest has exactly one. " +
  "NOT the same axis as `epic` (a bounded initiative that spans areas and ends) or `tags` (the nature of the work: bug, feat, chore) — a quest carries all three independently. " +
  "Call `project_context` first and REUSE an existing area with its exact casing: 'Auth' and 'auth' are distinct, and each new value silently registers a new area. " +
  "Only invent a name when the work genuinely lives in a part of the system none of the existing areas covers; prefer the project's own naming convention (an import path, where one exists).";
const READY_AT_DESCRIPTION =
  "When this quest last stopped being a draft: marked ready by hand (quest_ready), or released with its epic when the epic was marked ready. Absent for a quest that never left draft; it holds the last time only, so a quest drafted again keeps it.";
const DESCRIPTION_DESCRIPTION =
  "Quest description in Markdown. Plain text also works. HTML is not supported and any tags will be stripped. " +
  DIAGRAM_CAPABILITY;

/**
 * The epic a quest is filed under, carried on `quest_list` / `quest_get`
 * results. Includes the epic's own status (not just its identity) because
 * the status is the permission on the quest: it says why a `draft` quest
 * is one, and who makes it ready (#E178). Absent when the quest is filed
 * under no epic.
 */
const questEpicRefSchema = z.object({
  number: z
    .integer()
    .describe(
      "Per-project epic number ('Epic 3', from epic_list / epic_create).",
    ),
  title: z.string().describe("Epic title."),
  status: epicStatusSchema.describe(
    "Epic lifecycle status, and the permission on this quest. Under a `ready` or `in_progress` epic it can be accepted, assigned and completed, and accepting the first quest of a `ready` epic moves it to `in_progress`. Under a `draft` epic it is still being specified: the quest reads `draft` unless somebody already took or finished it, quest_accept refuses, and it becomes `todo` when the epic is marked ready (the owner's call, with epic_set_status). Under a `completed` epic it is a record, and the way forward is a new epic.",
  ),
});

// -----------------------------------------------------------------------------
// quest_list
// -----------------------------------------------------------------------------

export const questListParamsSchema = projectParamsSchema.extend({
  status: questStatusSchema
    .describe(
      'Filter by quest status. Omit to list the quests that can be worked: drafts and shelved quests are left out unless you ask for them by name (`status: "draft"`, `status: "shelved"`), and HELD quests are not: a held quest is blocked, not out of scope, and it is the one you may be able to unblock. `draft` is a quest specified and not ready to be taken: a loose one marked so, or any quest of a `draft` epic nobody took. `on_hold` is exclusive with `todo` and `in_progress`, so `status: "in_progress"` never returns a quest that is currently on hold.',
    )
    .optional(),
  search: z.string().describe("Search quests by title").optional(),
  tag: z
    .string()
    .describe(
      "Filter by a single tag (exact match against normalized — trimmed/lowercased — values). Call `quest_tags` first to discover what tags exist in the project.",
    )
    .optional(),
  epic: z
    .integer()
    .describe(
      "Filter to quests filed under a single epic, by its global id (the `id` field from epic_list / epic_get / epic_create, not the per-project `number`). An epic-filtered call returns that epic's drafts too, whatever the epic's status: it is how a draft epic's quests are read back.",
    )
    .optional(),
  epics: z
    .array(z.integer())
    .describe(
      "Filter to quests filed under any of several epics, by global id as for `epic`, their drafts included like `epic`. With `loose: true` the two OR together: those epics' quests, and the loose ones.",
    )
    .optional(),
  loose: z
    .boolean()
    .describe(
      'Only the quests filed under NO epic: the loose ones. This is the list to read when the task is the work that belongs to no epic, rather than filtering rows by a missing `epic` field. Loose drafts stay out of it like any default: add `status: "draft"` to read them.',
    )
    .optional(),
  assignee: z
    .string()
    .describe(
      "Filter by assignee: `me` (the account you act as), `none` (nobody's: free to take), `agent` (an agent job is working it now), or a member's handle (`username`, as `project_info` lists them) or user id. A `todo` quest may carry an assignee who has not started it: it is theirs to start.",
    )
    .optional(),
  limit: z
    .integer()
    .min(1)
    .max(100)
    .describe("Maximum number of quests to return (default: 20)")
    .optional(),
  offset: z
    .integer()
    .min(0)
    .describe("Number of quests to skip for pagination")
    .optional(),
  detail: z
    .enum(["summary", "full"])
    .describe(
      "How much of each quest to return. `summary` (the default) omits `description` and `objectives`, which is what you want for the common question of which quests exist and which ones moved. `full` inlines both, and is worth it only when you actually intend to read the bodies of everything you asked for: a project's worth of descriptions runs to tens of kilobytes. For one quest's body, call `quest_get`.",
    )
    .optional(),
});

export const questListResultSchema = z.object({
  quests: z.array(
    z.object({
      id: z.integer(),
      shortId: z.integer(),
      title: z.string(),
      description: z
        .string()
        .describe('Only returned when you pass `detail: "full"`.')
        .optional(),
      area: z.string(),
      priority: prioritySchema,
      size: questSizeSchema,
      status: questStatusSchema,
      objectives: z
        .array(objectiveSchema)
        .describe(
          'Only returned when you pass `detail: "full"`. `objectivesProgress` carries the counts either way, which is what a list scan actually needs.',
        )
        .optional(),
      objectivesProgress: z
        .object({
          completed: z.integer(),
          waived: z.integer(),
          total: z.integer(),
        })
        .describe(
          "How the checklist stands. `completed + waived` need not equal `total`: what is left is still open. A waived objective was closed without being done, with a reason on the record.",
        ),
      tags: z.array(z.string()),
      createdAt: z.datetime(),
      updatedAt: z
        .datetime()
        .describe(
          "Last time anything on the quest was written. This list is sorted by it (newest first) unless you filtered, so the rows that moved are at the top.",
        ),
      commentCount: z
        .integer()
        .describe("How many comments the quest's discussion carries."),
      commitCount: z
        .integer()
        .describe(
          "How many commits are recorded against the quest. Read them with `quest_get`.",
        ),
      attachmentCount: z
        .integer()
        .describe(
          "How many files are attached to the quest. Non-zero means `quest_get` will list them and `quest_attachment_get` can open them; a screenshot on a quest is usually the thing that explains it.",
        ),
      lastCommentAt: z
        .datetime()
        .describe(
          "When the most recent comment was posted. Absent when nobody has commented. Later than the last time you listed this project means someone spoke since, so read the thread with `quest_get` before writing back.",
        )
        .optional(),
      assignee: z
        .string()
        .describe(
          "Who the quest is assigned to: their handle (`username`), or their id when they have none. Absent: nobody's. On a `todo` quest it is an owner who has not started it: theirs to start, and quest_accept refuses anybody else.",
        )
        .optional(),
      assignedAt: z
        .datetime()
        .describe(
          "When a quest nobody started was assigned to its assignee: how long it has waited for them. Absent once started.",
        )
        .optional(),
      acceptedAt: z.datetime().optional(),
      agentJobId: z
        .uuid()
        .describe(
          "The agent job working this quest right now (#Q4350): set when a job's key accepted it, cleared when it is unassigned, completed or shelved, and when the job ends, which hands the quest back to `todo`. Absent: a person holds it, or nobody. `job_get` reads the job.",
        )
        .optional(),
      agentName: z
        .string()
        .describe(
          "The agent CLI the job in `agentJobId` runs (`claude`, #Q4353), drawn as its icon over the assignee's avatar in Lore. Present only beside `agentJobId`, and absent there when the job named no agent and its host chose its only one.",
        )
        .optional(),
      completedAt: z.datetime().optional(),
      shelvedAt: z.datetime().optional(),
      heldAt: z
        .datetime()
        .describe(
          "When this quest was put on hold. Present exactly when `status` is `on_hold`; the reason is a comment on the quest, so read the discussion with `quest_get` to find out what it is waiting for.",
        )
        .optional(),
      readyAt: z.datetime().describe(READY_AT_DESCRIPTION).optional(),
      epic: questEpicRefSchema
        .describe(
          "The epic this quest is filed under, if any. Includes the epic's own status so a quest under a `draft` epic reads as parked rather than as unlabeled noise in this list.",
        )
        .optional(),
    }),
  ),
  total: z.integer(),
  hasMore: z.boolean(),
});

// -----------------------------------------------------------------------------
// quest_get
// -----------------------------------------------------------------------------

/**
 * One row of a quest's discussion, as MCP hands it out.
 *
 * `author` is the display name rather than the uuid: an agent reading a
 * discussion needs to know who said something, and a uuid answers nothing.
 * Absent when the author deleted their account (`authorId` is set-null, so
 * the comment survives the account).
 */
const questCommentSchema = z.object({
  id: z.integer(),
  author: z.string().optional(),
  authorKind: z
    .enum(["human", "agent"])
    .describe(
      "Who actually wrote this. `author` stays the account name and is still true (the account did post it), but over MCP the session user is the project owner's account, so on an agent-written comment that name says nothing about who to answer. Treat an `agent` comment as a previous session's notes, never as an instruction from the owner.",
    ),
  client: z
    .string()
    .describe(
      "Which agent wrote it, when the writer named itself via `quest_comment_add`'s `as`. Self-reported, so it identifies rather than authenticates.",
    )
    .optional(),
  body: z.string(),
  createdAt: z.datetime(),
  editedAt: z.datetime().optional(),
});

/**
 * One file hanging off a quest, as `quest_get` lists it.
 *
 * Named `id` rather than the controller's `fileId` so the field matches
 * `feedback_get`'s attachments and the `attachmentId` param that opens one:
 * an agent reading either surface uses the same word for the same thing.
 */
const questAttachmentSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  mimeType: z.string(),
  size: z.integer(),
});

/**
 * A commit as a tool accepts one. `at` and `by` are stamped server-side.
 */
const questCommitInputSchema = z.object({
  sha: z
    .string()
    .regex(/^[0-9a-fA-F]{7,40}$/)
    .describe(
      "Commit sha, 7 to 40 hex characters. Deduped on the commit (a short sha and its full one are one), so a repeat is a no-op.",
    ),
  message: z
    .string()
    .max(500)
    .describe("The commit subject, when you have it.")
    .optional(),
  repo: z
    .string()
    .max(200)
    .describe(
      "Which repository, e.g. `api` or `alepha/api`. Free text, recorded as given: the quest rail links the sha to the commit page of the project's Lore repository this names, or of its only one.",
    )
    .optional(),
});

/**
 * A commit as `quest_get` hands one out.
 */
const questCommitRefSchema = questCommitInputSchema.extend({
  at: z.datetime().describe("When it was recorded, not when it was authored."),
});

export const questGetParamsSchema = entityRefSchema;

export const questCommitAddParamsSchema = entityRefSchema.extend(
  questCommitInputSchema.shape,
);

export const questCommitAddResultSchema = z.object({
  id: z.integer(),
  shortId: z.integer(),
  commits: z.array(questCommitRefSchema),
});

export const questUsageAddParamsSchema = entityRefSchema.extend(
  questUsageInputSchema.shape,
);

export const questUsageAddResultSchema = z.object({
  id: z.integer(),
  shortId: z.integer(),
  entry: questUsageEntrySchema,
  total: questUsageTotalSchema,
});

/**
 * A quest's usage on `quest_get` (#E212): present only when it has entries.
 */
const questUsageReadSchema = z.object({
  entries: z.array(questUsageEntrySchema.omit({ authorId: true })),
  total: questUsageTotalSchema,
});

export const questPullRequestAddParamsSchema = entityRefSchema.extend(
  pullRequestParamsShape,
);

export const questPullRequestAddResultSchema = z.object({
  id: z.integer(),
  shortId: z.integer(),
  pullRequests: z.array(pullRequestRefSchema),
});

export const questAttachmentGetParamsSchema = entityRefSchema.extend({
  attachmentId: z
    .uuid()
    .describe("Attachment id, from a `quest_get` `attachments[].id`."),
});

/**
 * ⚠️ No `mimeType` and no `data`, since 2026-09-06.
 *
 * This tool moves no bytes: it confirms the quest exists and hands back the
 * `lore attachments push` line to run. See `AttachmentPushCommand` for why.
 * The media type is guessed from the file's extension by the CLI, and
 * `--type` overrides it there.
 */
export const questAttachmentAddParamsSchema = entityRefSchema.extend({
  file: z
    .string()
    .min(1)
    .max(1000)
    .describe(
      "Path to the file on the machine you will run the command on, e.g. `./p75-after.png`. Used to fill in the returned command line; nothing is read here.",
    ),
  name: z
    .string()
    .min(1)
    .max(200)
    .describe(
      "Name to store it under, if it should differ from the file's own. Shown on the quest.",
    )
    .optional(),
});

export const questAttachmentAddResultSchema = attachmentPushResultSchema;

export const questCommentAddParamsSchema = entityRefSchema.extend({
  body: z
    .string()
    .min(1)
    .describe(
      `The comment, in Markdown. References are typed: \`[[#Q12]]\` is quest 12, \`[[#E3]]\` epic 3, \`[[#F12]]\` folio 12, \`[[#P120]]\` feedback 120, \`[[#R7]]\` release 7; written bare (\`#Q12\`) they become links too, and an untyped \`#12\` stays plain text. Mention a member with \`@name\`. ${DIAGRAM_CAPABILITY}`,
    ),
  as: z
    .string()
    .min(1)
    .max(60)
    .describe(
      "Your own name as a client, e.g. `claude-code`. Optional, and only ever used to label the comment more precisely: it is marked as agent-authored whether or not you pass this, so there is never a need to sign the body.",
    )
    .optional(),
});

export const questCommentAddResultSchema =
  questCommentSchema.extend(diagramWarningsShape);

export const questGetResultSchema = z.object({
  id: z.integer(),
  shortId: z.integer(),
  title: z.string(),
  description: z.string(),
  area: z.string(),
  priority: prioritySchema,
  size: questSizeSchema,
  status: questStatusSchema,
  objectives: z.array(objectiveSchema),
  projectId: z.integer(),
  releaseId: z.integer().optional(),
  createdAt: z.datetime(),
  updatedAt: z.datetime(),
  assignee: z
    .string()
    .describe(
      "Who the quest is assigned to: their handle (`username`), or their id when they have none. Absent: nobody's. On a `todo` quest it is an owner who has not started it: theirs to start, and quest_accept refuses anybody else.",
    )
    .optional(),
  assignedAt: z
    .datetime()
    .describe(
      "When a quest nobody started was assigned to its assignee. Absent once started.",
    )
    .optional(),
  acceptedAt: z.datetime().optional(),
  agentJobId: z
    .uuid()
    .describe(
      "The agent job working this quest right now (#Q4350): set when a job's key accepted it, cleared when it is unassigned, completed or shelved, and when the job ends, which hands the quest back to `todo`. Absent: a person holds it, or nobody. `job_get` reads the job.",
    )
    .optional(),
  agentName: z
    .string()
    .describe(
      "The agent CLI the job in `agentJobId` runs (`claude`, #Q4353), drawn as its icon over the assignee's avatar in Lore. Present only beside `agentJobId`, and absent there when the job named no agent and its host chose its only one.",
    )
    .optional(),
  completedAt: z.datetime().optional(),
  shelvedAt: z.datetime().optional(),
  heldAt: z.datetime().optional(),
  readyAt: z.datetime().describe(READY_AT_DESCRIPTION).optional(),
  dueAt: z.datetime().optional(),
  completionMessage: z.string().optional(),
  completionMessageUpdatedAt: z.datetime().optional(),
  tags: z.array(z.string()),
  dependsOn_shortId: z.integer().optional(),
  commits: z
    .array(questCommitRefSchema)
    .describe(
      "What shipped for this quest. Empty until someone records a sha with `quest_commit_add` or `quest_complete`. Lore does not know the repository, so there is nothing to click through to.",
    ),
  pullRequests: z
    .array(pullRequestRefSchema)
    .describe(
      "The pull requests recorded on this quest itself, with `quest_pull_request_add`. Usually empty for a quest in an epic, whose pull request is recorded on the epic: see `epicPullRequests`.",
    ),
  epicPullRequests: z
    .array(pullRequestRefSchema)
    .describe(
      "The epic's pull requests, present only when this quest is in an epic, has none of its own, and the epic has some: the pull request this quest shipped through, recorded once on the epic.",
    )
    .optional(),
  usage: questUsageReadSchema
    .describe(
      "What working this quest cost: one entry per session or job and model, oldest first, and their total. The headline (`total.costUsd`) sums job and measured entries; `total.selfReported` sums the self-reported ones apart. `unpriced` counts entries with no known dollars, which are missing from the total, not zero. Absent when nothing was recorded.",
    )
    .optional(),
  live: z
    .array(questLiveCopySchema)
    .describe(
      "The deployed copies running this quest's commits: the quest's commit is in the history of the commit each copy's newest succeeded deployment ran, as recorded when its build was pushed. `dirty` means that build came from a working tree with uncommitted changes (live, unverified); `since` is when it went live there. Empty does NOT mean the quest is not live: a copy whose set is unknown (deployed before Lore recorded commits, or from a shallow clone) cannot say. Absent when the project has no deploys.",
    )
    .optional(),
  attachments: z
    .array(questAttachmentSchema)
    .describe(
      "Files attached to the quest. Open one with `quest_attachment_get`: images come back as an inline image block, so a screenshot the owner attached is readable rather than merely announced. Images pasted into the description are folded in here too.",
    ),
  discussion: z
    .array(questCommentSchema)
    .describe(
      "The quest's discussion, oldest first. Human comments only — the quest's own history events are not included. Capped at the most recent 50; `discussionTruncated` says whether older ones were dropped.",
    ),
  discussionTruncated: z
    .boolean()
    .describe(
      "True when the discussion above is only the most recent slice. Nothing here fetches the rest: reopen the quest in Lore to read the full thread.",
    ),
  epic: questEpicRefSchema
    .describe(
      "The epic this quest is filed under, if any. quest_get is direct addressing (design §5.3) so it always resolves regardless of the epic's status.",
    )
    .optional(),
});

// -----------------------------------------------------------------------------
// quest_objective_set
// -----------------------------------------------------------------------------

export const questObjectiveSetParamsSchema = entityRefSchema.extend({
  objectiveId: z
    .integer()
    .min(0)
    .describe("The objective's id, from `quest_get`'s `objectives[].id`."),
  completed: z
    .boolean()
    .describe(
      "The state to leave the objective in. This SETS rather than toggles, so sending the state it is already in is a no-op and calling twice is safe.",
    ),
});

export const questObjectiveSetResultSchema = z.object({
  id: z.integer(),
  shortId: z.integer(),
  objectives: z
    .array(objectiveSchema)
    .describe("The quest's objectives after the change."),
});

// -----------------------------------------------------------------------------
// quest_create
// -----------------------------------------------------------------------------

export const questCreateParamsSchema = projectParamsSchema.extend({
  title: z.string().describe("Quest title"),
  description: z.string().describe(DESCRIPTION_DESCRIPTION),
  area: z.string().describe(AREA_DESCRIPTION),
  priority: prioritySchema.describe(PRIORITY_DESCRIPTION),
  size: questSizeSchema.describe(SIZE_DESCRIPTION).optional(),
  dueAt: z.datetime().describe(DUE_DESCRIPTION).optional(),
  objectives: z
    .array(objectiveInputSchema)
    .max(MAX_QUEST_OBJECTIVES)
    .describe(
      `List of objectives/subquests. At most ${MAX_QUEST_OBJECTIVES}: past that the work is not one quest, so split it rather than lengthening the list. Stated here so you read it before the call fails.`,
    )
    .optional(),
  tags: z
    .array(z.string())
    .describe(
      "Free-form labels for the **nature** of the quest (`bug`, `feat`, `chore`, `regression`, `quick-win`, …). Orthogonal to `area` which labels the **module / scope**. Normalized server-side (trim, lowercase, dedupe). Reuse existing tags when possible — call `quest_tags` first.",
    )
    .optional(),
  dependsOn_shortId: z
    .integer()
    .describe(
      "Per-project shortId of a predecessor quest. While the predecessor is incomplete, `quest_accept` refuses to start this quest. Use to express 'this can't start until that one is done' (typical setup quest gating a follow-up).",
    )
    .optional(),
  feedback_shortId: z
    .integer()
    .describe(
      "Per-project shortId of an ACCEPTED feedback item to link this quest to (it then shows under that item's 'linked quests'). Needs `feedback:triage`; the feedback must already be accepted (accept it first via feedback_accept).",
    )
    .optional(),
  epic_number: z
    .integer()
    .describe(
      'Per-project number of an epic to file this quest under (see epic_list / epic_create). The epic must be `draft` or `ready`: an in-progress epic\'s plan is frozen and a completed one is a record, and either refuses the whole call, so no quest is created. Filed into a `draft` epic, the quest is a draft (`status: "draft"`) until the epic is marked ready, so `quest_list`\'s default leaves it out: read it back with `quest_list`\'s `epic:` filter or `status: "draft"`. With `accept: true`, the accept is refused while the epic is a draft and the reason lands in `acceptNote`; into a `ready` epic, that accept starts the epic and freezes its quest set. Member-gated, like every other epic mutation.',
    )
    .optional(),
  release_tag: z
    .string()
    .describe(
      "Tag of the release this quest ships in, e.g. `0.28.0` (see release_list). A release HOLDS the quests assigned to it, so this is what puts the quest in one. ⚠️ Naming it here is not the only way in: if the project has a DEFAULT release (see release_set_default), a quest completed without one, and inheriting none from its epic, lands there. Refused if that release has already been published.",
    )
    .optional(),
  draft: z
    .boolean()
    .describe(
      'Create the quest as a draft (`status: "draft"`): specified, not ready to be taken, until somebody marks it ready with quest_ready. Pass it when a person asks for a quest nobody should take yet; leave it off for work you found and will not take now, which is filed to do and tagged `needs-answer` or `needs-human` when it waits on a person. Defaults to false: a quest is born to do. Refused with `accept: true`, and with an `epic_number` naming an epic that is not a draft, before anything is written; filed into a draft epic, the quest is a draft whatever this says.',
    )
    .optional(),
  assignee: z
    .string()
    .describe(
      "A member to assign the quest to as it is created, by handle (their `username`, as `project_info` lists the members) or user id: the quest stays `todo`, assigned, and the assignee starts it with quest_accept. Refused before anything is written when it names nobody who can work quests, or beside `accept: true` (which assigns you).",
    )
    .optional(),
  accept: z
    .boolean()
    .describe(
      "Immediately accept (assign to yourself) the quest right after it is created — the MCP equivalent of the UI's 'Create and accept' button, so an agent about to work the quest skips a separate quest_accept round-trip. Defaults to false. Best-effort: if the quest can't be accepted yet (e.g. it depends on an incomplete predecessor) it is still created and left in the 'todo' lane, with `acceptNote` explaining why.",
    )
    .optional(),
});

export const questCreateResultSchema = z.object({
  id: z.integer(),
  shortId: z.integer(),
  title: z.string(),
  createdAt: z.datetime(),
  status: questStatusSchema.describe(
    "The quest's status once the call is done, after the epic filing and the accept: `draft` when it was created as one or filed into a `draft` epic, `in_progress` when the accept landed, `todo` otherwise.",
  ),
  // Present (and `accept: true` was requested) when the accept landed —
  // the quest is in the 'in_progress' lane, assigned to the caller.
  acceptedAt: z.datetime().optional(),
  // Present when `accept: true` was requested but the accept was refused
  // (e.g. blocked by an incomplete predecessor). The quest is still
  // created; this explains why it stayed in the 'todo' lane.
  acceptNote: z.string().optional(),
  /**
   * The member it was assigned to, when `assignee` was given (#E196).
   */
  assignee: z.string().optional(),
  ...diagramWarningsShape,
});

// -----------------------------------------------------------------------------
// quest_accept
// -----------------------------------------------------------------------------

export const questAcceptParamsSchema = entityRefSchema;

export const questAcceptResultSchema = z.object({
  id: z.integer(),
  shortId: z.integer(),
  title: z.string(),
  acceptedAt: z.datetime(),
});

// -----------------------------------------------------------------------------
// quest_shelve / quest_unshelve
// -----------------------------------------------------------------------------

export const questShelveParamsSchema = entityRefSchema;

export const questShelveResultSchema = z.object({
  id: z.integer(),
  shortId: z.integer(),
  title: z.string(),
  shelvedAt: z.datetime(),
});

export const questUnshelveParamsSchema = entityRefSchema;

export const questUnshelveResultSchema = z.object({
  id: z.integer(),
  shortId: z.integer(),
  title: z.string(),
  status: questStatusSchema,
});

// -----------------------------------------------------------------------------
// quest_ready / quest_draft
// -----------------------------------------------------------------------------

export const questReadyParamsSchema = entityRefSchema;

export const questReadyResultSchema = z.object({
  id: z.integer(),
  shortId: z.integer(),
  title: z.string(),
  status: questStatusSchema,
  readyAt: z.datetime().describe(READY_AT_DESCRIPTION).optional(),
});

export const questDraftParamsSchema = entityRefSchema;

export const questDraftResultSchema = z.object({
  id: z.integer(),
  shortId: z.integer(),
  title: z.string(),
  status: questStatusSchema,
});

// -----------------------------------------------------------------------------
// quest_hold / quest_unhold
// -----------------------------------------------------------------------------

export const questHoldParamsSchema = entityRefSchema.extend({
  reason: z
    .string()
    .min(1)
    .describe(
      "Why this quest is blocked, and ideally what would unblock it. REQUIRED: a hold with no reason is indistinguishable from an abandoned quest. This is posted as a comment on the quest's discussion, not stored on a field, so `@handle` reaches that project member's inbox exactly as it does in `quest_comment_add` — mention whoever you are waiting on.",
    ),
  until: z
    .datetime()
    .describe(
      "When the hold lifts on its own, as an ISO 8601 datetime in the future. Within the hour after it, the quest goes back to `todo` (unassigned, whatever it was before) and a line in its discussion says so; nobody is notified. Omit it for a hold that waits for somebody to lift it.",
    )
    .optional(),
});

export const questHoldResultSchema = z.object({
  id: z.integer(),
  shortId: z.integer(),
  title: z.string(),
  heldAt: z.datetime(),
  /**
   * When the hold lifts on its own, if it was given a date.
   */
  heldUntil: z.datetime().optional(),
  status: questStatusSchema,
});

export const questUnholdParamsSchema = entityRefSchema;

export const questUnholdResultSchema = z.object({
  id: z.integer(),
  shortId: z.integer(),
  title: z.string(),
  /**
   * What the quest went back to, which is whatever it was before the hold.
   * Worth returning rather than assuming `todo`: a quest held while somebody
   * had it comes back `in_progress`, still theirs.
   */
  status: questStatusSchema,
});

// -----------------------------------------------------------------------------
// quest_unassign
// -----------------------------------------------------------------------------

export const questUnassignParamsSchema = entityRefSchema.extend({
  keepAssignee: z
    .boolean()
    .describe(
      "Clear only the start and keep the assignee: the quest goes back to `todo`, still theirs, with their reminder. How a run hands back a quest that was assigned to it before it started. Refused on a quest nobody started.",
    )
    .optional(),
});

// -----------------------------------------------------------------------------
// quest_assign
// -----------------------------------------------------------------------------

export const questAssignParamsSchema = entityRefSchema.extend({
  user: z
    .string()
    .describe(
      "The member to assign the quest to: their handle (`username`, as `project_info` lists the members, with or without `@`) or their user id. Yourself included.",
    ),
});

export const questAssignResultSchema = z.object({
  id: z.integer(),
  shortId: z.integer(),
  title: z.string(),
  status: questStatusSchema,
  /**
   * The assignee's handle (their `username`), or their id when they have none.
   */
  assignee: z.string(),
});

export const questUnassignResultSchema = z.object({
  id: z.integer(),
  shortId: z.integer(),
  title: z.string(),
  status: questStatusSchema,
});

// -----------------------------------------------------------------------------
// quest_reminder_set
// -----------------------------------------------------------------------------

export const questReminderSetParamsSchema = entityRefSchema.extend({
  interval: z
    .enum(["daily", "weekly", "monthly", "off"])
    .describe(
      "How often the assignee is reminded; `off` clears the reminder. The first one is due one interval from now.",
    ),
});

export const questReminderSetResultSchema = z.object({
  id: z.integer(),
  shortId: z.integer(),
  title: z.string(),
  interval: z.enum(["daily", "weekly", "monthly", "off"]),
  nextAt: z.string().optional(),
});

// -----------------------------------------------------------------------------
// quest_complete
// -----------------------------------------------------------------------------

export const questCompleteParamsSchema = entityRefSchema.extend({
  message: z
    .string()
    .describe(
      `Optional summary of what was accomplished — files touched, decisions made, anything a future reader (human or AI) would need to understand why this quest is closed. Markdown supported. Strongly encouraged: leave a trail so the next session has context. ${DIAGRAM_CAPABILITY}`,
    )
    .optional(),
  waive: z
    .array(
      z.object({
        objectiveId: z
          .integer()
          .min(0)
          .describe("The objective's id, from `quest_get`."),
        reason: z
          .string()
          .min(1)
          .describe(
            "Why this objective is being closed without being done, e.g. 'manual step, the owner walks the plateau in the live app'. Shown on the quest next to the objective.",
          ),
      }),
    )
    .describe(
      "Objectives you did NOT do, each with the reason. They stay unticked and carry the reason on the record; never tick a box for work you did not personally do, since nothing downstream can tell a false tick from a real one. An objective that is neither ticked nor waived still blocks completion.",
    )
    .optional(),
  commits: z
    .array(questCommitInputSchema)
    .describe(
      "What shipped, recorded on the quest so the next reader does not have to grep a git log for the quest number. Add a sha that only turns up after the merge with `quest_commit_add`.",
    )
    .optional(),
  usage: z
    .array(questUsageInputSchema)
    .max(20)
    .describe(
      "What working the quest cost, one entry per model, as `quest_usage_add` takes it. Measured figures (`lore quest usage add` reads them from your session's log) over self-reported ones; never invent numbers. Refused to an agent job, whose usage Lore records itself.",
    )
    .optional(),
});

export const questCompleteResultSchema = z.object({
  id: z.integer(),
  shortId: z.integer(),
  title: z.string(),
  completedAt: z.datetime(),
  /**
   * The release this quest landed in because the project's DEFAULT release
   * caught it, by tag.
   *
   * ⚠️ Present ONLY when the default fired. Absent when the quest already
   * named a release, when it inherits one from its epic, and when the
   * project has no default - so this is never a report of where the quest
   * is, only of a move nobody asked for. An agent that closes ten quests and
   * discovers afterwards that they all went into `0.30.0` has been given a
   * surprise it could have been told about at the time.
   */
  landing: z
    .boolean()
    .describe(
      "True when the quest completed as `landing`: it carries an open or draft pull request, so its work is done and not on the default branch yet. A merge of that pull request makes it `completed`. Absent otherwise.",
    )
    .optional(),
  release: z
    .string()
    .describe(
      "Tag of the release this quest landed in because the project's default release caught it. Absent unless that happened: a quest that already named a release, or inherits one from its epic, is never moved.",
    )
    .optional(),
  ...diagramWarningsShape,
});

// -----------------------------------------------------------------------------
// quest_update
// -----------------------------------------------------------------------------

export const questUpdateParamsSchema = entityRefSchema.extend({
  title: z.string().describe("New quest title").optional(),
  description: z.string().describe(`New ${DESCRIPTION_DESCRIPTION}`).optional(),
  area: z
    .string()
    .describe(
      `New ${AREA_DESCRIPTION} Allowed on a COMPLETED quest: an area rename already rewrites completed quests wholesale (\`AreaService.rename\` filters on nothing else), so a single-quest correction being refused was an inconsistency rather than a guarantee.`,
    )
    .optional(),
  priority: prioritySchema.describe(`New ${PRIORITY_DESCRIPTION}`).optional(),
  size: questSizeSchema.describe(`New ${SIZE_DESCRIPTION}`).optional(),
  dueAt: z
    .datetime()
    .nullable()
    .describe(
      `New ${DUE_DESCRIPTION} Pass null to clear it; omit to leave it alone.`,
    )
    .optional(),
  objectives: z
    .array(objectiveInputSchema)
    .describe(
      `Updated list of objectives, for REWORDING or REORDERING them. Pass the full new array: it REPLACES the existing one, so an omitted objective is deleted. Carry each surviving objective's \`id\` from \`quest_get\`: an item that arrives without one is treated as brand new, which renames it as far as the quest's history is concerned. Omit this field entirely to leave objectives unchanged. To merely tick or untick one, use \`quest_objective_set\` instead. At most ${MAX_QUEST_OBJECTIVES}: past that the work is not one quest, so split it rather than lengthening the list. A quest that is ALREADY longer than that predates the cap and may be passed back unchanged or shortened, just not grown.`,
    )
    .optional(),
  completionMessage: z
    .string()
    .describe(
      `Rewrite the post-completion summary. Allowed on already-completed quests, alongside \`release_tag\`, \`feedback_shortId\`, \`area\`, \`tags\` and \`epic_number\` — the quest BODY (title, description, objectives) is what stays frozen. Pass an empty string to clear. Markdown supported. ${DIAGRAM_CAPABILITY}`,
    )
    .optional(),
  tags: z
    .array(z.string())
    .describe(
      "Replace the quest's tags. Normalized server-side (trim, lowercase, dedupe). Pass an empty array to clear. Call `quest_tags` to discover existing tags. Allowed on a COMPLETED quest: tags are what reports group by, and a tag added to a project's vocabulary has to be usable on the history that motivated it.",
    )
    .optional(),
  dependsOn_shortId: z
    .integer()
    .describe(
      "Reparent the quest's predecessor to the quest with this per-project shortId (Questline). Pass 0 to clear the dependency. While a non-null predecessor is incomplete, `quest_accept` is blocked.",
    )
    .optional(),
  feedback_shortId: z
    .integer()
    .describe(
      "Link this quest to the ACCEPTED feedback item with this per-project shortId (shows under that item's 'linked quests'). Pass 0 to clear the link. Needs `feedback:triage` to link; the feedback must already be accepted. Allowed on a COMPLETED quest, which is the usual case: which reported issue the work resolved is normally established after the fact, and there is no 'link an existing quest' endpoint on the feedback side.",
    )
    .optional(),
  epic_number: z
    .integer()
    .describe(
      "Reparent the quest to the epic with this per-project number (see epic_list). Pass 0 to remove it from its current epic. Both ends must be `draft` or `ready`: a quest cannot be pushed into a frozen plan (an in-progress or completed epic) any more than pulled out of one, whatever the quest's own status, and the refusal names the epic and the route (shelve, or a new epic). Member-gated, like every other epic mutation.",
    )
    .optional(),
  release_tag: z
    .string()
    .describe(
      "Move the quest into the release with this tag, e.g. `0.28.0` (see release_list). Pass an empty string to take it out of its current release. Refused when either the release it is leaving or the one it is joining has already been published - a published release's contents are its record.",
    )
    .optional(),
  expectedUpdatedAt: z
    .datetime()
    .describe(
      "The `updatedAt` you got from `quest_get`. If the quest has changed since, the update is refused with a 409 instead of overwriting whatever the other writer put there: re-read the quest and reapply your edit on top. Optional, but pass it whenever you are editing something a person may also be editing. The result carries the new `updatedAt`, so a chain of writes needs no extra `quest_get`.",
    )
    .optional(),
});

export const questUpdateResultSchema = z.object({
  id: z.integer(),
  shortId: z.integer(),
  title: z.string(),
  updatedAt: z.datetime(),
  status: questStatusSchema.describe(
    "The status the quest is in after the update. Moving it with `epic_number` can change it: into a `draft` epic a to-do quest becomes `draft`, into a `ready` or `in_progress` one a draft becomes `todo`, and out of a draft epic a draft stays one, now loose (a held one excepted).",
  ),
  ...diagramWarningsShape,
});

// -----------------------------------------------------------------------------
// quest_tags
// -----------------------------------------------------------------------------

export const questTagsParamsSchema = projectParamsSchema;

export const questTagsResultSchema = z.object({
  tags: z.array(z.string()),
});

// -----------------------------------------------------------------------------
// quest_delete
// -----------------------------------------------------------------------------

export const questDeleteParamsSchema = entityRefSchema;

export const questDeleteResultSchema = z.object({
  ok: z.boolean(),
});

// -----------------------------------------------------------------------------
// quest_mark_landed
// -----------------------------------------------------------------------------

export const questMarkLandedParamsSchema = entityRefSchema.extend({
  epic_number: z
    .integer()
    .describe(
      "Mark every landing quest of this epic (its per-project number, `3` for E3) landed instead of one quest; needs `project` or `project_name`.",
    )
    .optional(),
});

export const questMarkLandedResultSchema = z.object({
  quest: z
    .object({
      id: z.integer(),
      shortId: z.integer(),
      title: z.string(),
      status: z.string(),
    })
    .describe("The quest marked landed, when one was named.")
    .optional(),
  epic: z
    .object({
      number: z.integer(),
      status: z.string(),
    })
    .describe(
      "The epic whose landing quests were marked landed, when `epic_number` was passed.",
    )
    .optional(),
});
