import { z } from "alepha";

import { MAX_QUEST_OBJECTIVES } from "./questObjectivesLimit.ts";

export const questCreateSchema = z.object({
  title: z.string(),
  // Optional — a title-only quest is allowed (sometimes the title says it
  // all). Defaults to "" server-side in createQuest so the NOT-NULL
  // `quests.description` column stays happy (no migration).
  description: z.string().meta({ size: "rich" }).optional(),
  // Mirrors `areas.name`'s `.max(48)` — without it, a too-long area throws
  // from inside `ensureArea` (the repository validates on write) instead of
  // failing this request's own schema validation, turning a clean 400 into
  // an opaque 500.
  area: z.string().max(48),
  priority: z.enum(["optional", "low", "medium", "high"]),
  /**
   * T-shirt size, 1 (XS) to 5 (XL). See the entity for what it claims.
   *
   * Optional on the wire with a server-side default of 3 (M), even though the
   * form always sends one: Lore's own programmatic creators (error
   * forwarding, feedback acceptance) have no basis for a value, and forcing
   * them to supply one is precisely what discredited the erased `difficulty`
   * (its error path hardcoded `2`). An absent size means "nobody sized it",
   * and 3 is the same neutral middle the backfill used.
   */
  size: z.integer().min(1).max(5).optional(),
  /**
   * Optional, glanceable time estimate in minutes (motivation aid, surfaced
   * as a `~15m` pill in the questlog). `null` clears it on update, a positive
   * integer sets it, omit to leave unchanged. Not tied to rewards.
   *
   * No `.min(1)` here on purpose: the handler treats any non-positive value as
   * "no estimate" (the UI can't produce one), so `0` is accepted and normalized
   * to none rather than rejected.
   */
  estimateMinutes: z.integer().nullable().optional(),
  /**
   * Optional deadline. Omit for the normal case of a quest with no date.
   */
  dueAt: z.datetime().nullable().optional(),
  projectId: z.integer(),
  /**
   * Optional release this quest ships in. Validated at handler time against
   * `ReleaseAttachmentService`: the release must belong to the same project
   * and must not already be published.
   */
  releaseId: z.integer().optional(),
  /**
   * Capped at {@link MAX_QUEST_OBJECTIVES}. A flat cap is right HERE and
   * wrong on update: a new quest has no history to be refused for.
   */
  objectives: z
    .array(
      z.object({
        title: z.string(),
        completed: z.boolean(),
      }),
    )
    .max(MAX_QUEST_OBJECTIVES)
    .default([])
    .optional(),
  attachments: z.array(z.uuid()).default([]).optional(),
  /**
   * Free-form labels for the nature of the quest (`bug`, `feat`, `chore`,
   * …). Normalized server-side (trim, lowercase, dedupe). Orthogonal to
   * `area` which labels the module / scope.
   */
  tags: z.array(z.string()).default([]).optional(),
  /**
   * Optional feedback this quest was spawned from. When set, the quest is
   * linked back to the feedback so its reporter can follow progression.
   * Validated at handler time: the feedback must belong to the same project,
   * be in `accepted` state, and the caller must be the project owner.
   */
  feedbackId: z.integer().optional(),
  /**
   * Optional predecessor quest. Validated server-side: must belong to the
   * same project and cannot point at the quest itself. While the
   * predecessor's `completedAt` is null, `acceptQuest` refuses to start
   * this quest.
   */
  dependsOn: z.integer().nullable().optional(),
  /**
   * Born a draft: specified, not ready to be taken, until somebody marks it
   * ready. Absent, the quest is born `todo`. A quest filed into a draft epic
   * is a draft whatever this says, since the epic decides.
   */
  draft: z.boolean().optional(),
  /**
   * Optional epic to file the new quest into in the same transaction (#Q5474).
   * Routed through `EpicController.attachQuest` inside the create transaction
   * so any attach refusal rolls back the quest creation.
   */
  epicId: z.integer().optional(),
  /**
   * Optional member user id to assign the new quest to in the same transaction
   * (#Q5474). Routed through `QuestController.assignQuest` inside the create
   * transaction so any assignment refusal rolls back the quest creation.
   */
  assigneeId: z.uuid().optional(),
});
