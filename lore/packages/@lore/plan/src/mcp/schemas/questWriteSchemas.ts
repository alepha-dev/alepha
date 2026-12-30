import {
  DIAGRAM_CAPABILITY,
  diagramWarningsShape,
  entityRefSchema,
  prioritySchema,
  projectParamsSchema,
} from "@lore/core/schemas";
import { z } from "alepha";

import { questChangeSchema } from "../../api/schemas/questChangeSchema.ts";
import { MAX_QUEST_OBJECTIVES } from "../../api/schemas/questObjectivesLimit.ts";
import { questStatusSchema } from "../../api/schemas/questResourceSchema.ts";
import { objectiveInputSchema } from "./objectiveInputSchema.ts";
import { objectiveSchema } from "./objectiveSchema.ts";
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
const DESCRIPTION_DESCRIPTION =
  "Quest description in Markdown. Plain text also works. HTML is not supported and any tags will be stripped. " +
  DIAGRAM_CAPABILITY;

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
      "Tag of the release this quest ships in, e.g. `0.28.0` (see release_list). A release HOLDS the quests assigned to it, so this is what puts the quest in one. ⚠️ Naming it here is not the only way in: if the project has a DEFAULT release (see release_set_default), a quest completed without one, and inheriting none from its epic, lands there. Refused if that release has already been published. In a DRAFT release the quest is born a draft.",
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
      "Move the quest into the release with this tag, e.g. `0.28.0` (see release_list). Pass an empty string to take it out of its current release; with `epic_number`, the quest then takes that epic's release. Refused when either the release it is leaving or the one it is joining has already been published - a published release's contents are its record. Moved into a DRAFT release the quest becomes a draft, and one started, completed, on hold or of an epic that is not a draft is refused.",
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
  changes: z
    .array(questChangeSchema)
    .describe(
      "What this call changed, one entry a field: `from` and `to` when they are short enough to print, `added` and `removed` as lines of a text or as objectives. Empty when nothing did.",
    ),
  ...diagramWarningsShape,
});

// -----------------------------------------------------------------------------
// quest_delete
// -----------------------------------------------------------------------------

export const questDeleteParamsSchema = entityRefSchema;

export const questDeleteResultSchema = z.object({
  ok: z.boolean(),
});
