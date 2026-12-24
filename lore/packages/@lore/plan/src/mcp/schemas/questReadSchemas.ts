import {
  entityRefSchema,
  epicStatusSchema,
  prioritySchema,
  projectParamsSchema,
  writtenByBotSchema,
} from "@lore/core/schemas";
import { z } from "alepha";

import { questLiveCopySchema } from "../../api/schemas/questLiveCopySchema.ts";
import { questReleaseWaitSchema } from "../../api/schemas/questReleaseWaitSchema.ts";
import { questStatusSchema } from "../../api/schemas/questResourceSchema.ts";
import { questUsageEntrySchema } from "../../api/schemas/questUsageEntrySchema.ts";
import { questUsageTotalSchema } from "../../api/schemas/questUsageTotalSchema.ts";
import { objectiveSchema } from "./objectiveSchema.ts";
import { pullRequestRefSchema } from "./pullRequestSchemas.ts";
import {
  questAttachmentSchema,
  questCommentSchema,
  questCommitRefSchema,
} from "./questArtifactSchemas.ts";
import { QUEST_READY_AT_DESCRIPTION } from "./questLifecycleSchemas.ts";
import { questSizeSchema } from "./questSizeSchema.ts";

/**
 * `waitsForRelease` on `quest_list` and `quest_get` (#Q6321).
 */
const QUEST_WAITS_FOR_RELEASE_DESCRIPTION =
  "Why nobody can accept this quest yet: its release (its own, else its epic's) is `release`, which depends on `predecessor`, and that one is not published. Absent once it is, on a quest already started, and on every quest whose release depends on nothing. Leave the quest until then.";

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

/**
 * A quest's usage on `quest_get` (#E212): present only when it has entries.
 */
const questUsageReadSchema = z.object({
  entries: z.array(questUsageEntrySchema.omit({ authorId: true })),
  total: questUsageTotalSchema,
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
      agentBot: writtenByBotSchema
        .describe(
          "The bot the job in `agentJobId` is a session of, beside the CLI it runs in `agentName`.",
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
      readyAt: z.datetime().describe(QUEST_READY_AT_DESCRIPTION).optional(),
      waitsForRelease: questReleaseWaitSchema
        .describe(QUEST_WAITS_FOR_RELEASE_DESCRIPTION)
        .optional(),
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

export const questGetParamsSchema = entityRefSchema;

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
  agentBot: writtenByBotSchema
    .describe(
      "The bot the job in `agentJobId` is a session of, beside the CLI it runs in `agentName`.",
    )
    .optional(),
  branch: z
    .string()
    .describe(
      "The branch the quest was worked on (#Q5815): the source branch of the agent job that last accepted it (`e/<n>`, `q/<id>`, a run's `b/<job>`). Lore's landing run lands its commits from there. Absent: no job recorded one, and Lore looks for its epic's `e/<n>` or its own `q/<id>`.",
    )
    .optional(),
  completedAt: z.datetime().optional(),
  shelvedAt: z.datetime().optional(),
  heldAt: z.datetime().optional(),
  waitsForRelease: questReleaseWaitSchema
    .describe(QUEST_WAITS_FOR_RELEASE_DESCRIPTION)
    .optional(),
  readyAt: z.datetime().describe(QUEST_READY_AT_DESCRIPTION).optional(),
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
      "The pull requests this quest shipped through before Quest Flow: read-only history, never written any more. Usually empty for a quest in an epic, whose pull request was recorded on the epic: see `epicPullRequests`.",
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
// quest_tags
// -----------------------------------------------------------------------------

export const questTagsParamsSchema = projectParamsSchema;

export const questTagsResultSchema = z.object({
  tags: z.array(z.string()),
});
