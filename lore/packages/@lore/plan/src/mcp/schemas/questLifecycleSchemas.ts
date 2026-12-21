import {
  DIAGRAM_CAPABILITY,
  diagramWarningsShape,
  entityRefSchema,
} from "@lore/core/schemas";
import { z } from "alepha";

import { questStatusSchema } from "../../api/schemas/questResourceSchema.ts";
import { questUsageInputSchema } from "../../api/schemas/questUsageInputSchema.ts";
import { questCommitInputSchema } from "./questArtifactSchemas.ts";

export const QUEST_READY_AT_DESCRIPTION =
  "When this quest last stopped being a draft: marked ready by hand (quest_ready), or released with its epic when the epic was marked ready. Absent for a quest that never left draft; it holds the last time only, so a quest drafted again keeps it.";

// -----------------------------------------------------------------------------
// quest_accept
// -----------------------------------------------------------------------------

export const questAcceptParamsSchema = entityRefSchema.extend({
  branch: z
    .string()
    .max(200)
    .describe(
      "The branch you will push this quest's commit to, so Lore lands it from there: `q/<quest number>`, `e/<epic number>`, or `b/` and 8 hexadecimal characters for a run working several quests on one branch. Pass it when you work several quests on one branch in a session Lore did not start. Omitted: the quest's own `q/<number>` (its epic's `e/<number>`). An agent job's own branch is recorded whatever this says.",
    )
    .optional(),
});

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
  readyAt: z.datetime().describe(QUEST_READY_AT_DESCRIPTION).optional(),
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

// -----------------------------------------------------------------------------
// quest_review / quest_approve / quest_request_changes (#E241, #Q5712)
// -----------------------------------------------------------------------------

export const questReviewParamsSchema = entityRefSchema.extend({
  message: z
    .string()
    .max(4000)
    .describe("Optional note posted for the reviewer.")
    .optional(),
});

export const questApproveParamsSchema = entityRefSchema.extend({
  message: z
    .string()
    .max(4000)
    .describe("Optional approval or completion summary.")
    .optional(),
});

export const questRequestChangesParamsSchema = entityRefSchema.extend({
  reason: z
    .string()
    .min(1)
    .max(4000)
    .describe("Why changes are requested; posted as a comment on the quest."),
});

export const questReviewResultSchema = z.object({
  id: z.integer(),
  shortId: z.integer(),
  title: z.string(),
  status: z.string(),
});
