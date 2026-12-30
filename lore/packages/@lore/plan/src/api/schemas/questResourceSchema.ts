import { signedBotSchema } from "@lore/core/schemas";
import { type Infer, z } from "alepha";

import { quests } from "../entities/quests.ts";
import { questChangeSchema } from "./questChangeSchema.ts";
import { questLiveCopySchema } from "./questLiveCopySchema.ts";
import { questReleaseWaitSchema } from "./questReleaseWaitSchema.ts";

/**
 * Quest status derived from completedAt / landingAt / heldAt / acceptedAt /
 * shelvedAt / draftAt.
 *
 * `landing` (#Q5099, epic #E211) is a completed quest whose pull request is
 * still open: `completedAt` stays set (the dependency gate and the metrics
 * read it), and `landingAt` beside it says the work is not on main yet. The
 * merge clears `landingAt`.
 *
 * `draft` is a quest that is specified and not ready to be taken (#E178):
 * it only ever replaces `todo`, and it cannot be accepted or held.
 *
 * `on_hold` is derived like the rest, which is the whole reason it can be a
 * status at all: nothing stores "held from where", because `acceptedAt`
 * stays set underneath a hold and reappears the moment it is lifted.
 *
 * `acceptedBy` is the assignee whatever the status (#E196): a `todo` or
 * `draft` quest may carry one that has not started it. Only `acceptedAt`
 * makes a quest `in_progress`.
 */
export const questStatusSchema = z.enum([
  "draft",
  "todo",
  "in_progress",
  "on_hold",
  "review",
  "landing",
  "completed",
  "shelved",
]);

/**
 * Computed metadata attached to every quest resource.
 */
const questMetadataSchema = z.object({
  status: questStatusSchema,
  /**
   * `completed + waived` need not equal `total`: an objective that is
   * neither is simply still open. A waived one is counted separately
   * rather than folded into `completed` on purpose, because the whole
   * point of a waiver is that the work was not done.
   */
  objectivesProgress: z.object({
    completed: z.integer(),
    waived: z.integer(),
    total: z.integer(),
  }),
  totalTimeSpent: z.integer(),
  /**
   * The deployed copies running the quest's commits (#E154), on a list read
   * that asked for them (`getQuests` with `withLive`). Absent otherwise, and
   * an empty list is "on no copy whose set is known", never "not live".
   */
  live: z.array(questLiveCopySchema).optional(),
  /**
   * The quest's branch: the one a job recorded when it accepted it (#Q5815),
   * else the canonical Quest Flow branch (`q/<shortId>` for a loose quest;
   * absent on epic quests which share `e/<epicNumber>` on their epic).
   */
  branch: z.string().optional(),
  /**
   * The release an unstarted quest waits for (#Q6321): accepting it is
   * refused until that one is published. Absent when nothing holds it back.
   */
  waitsForRelease: questReleaseWaitSchema.optional(),
  /**
   * Why a held quest is held (#Q6517): the start of the comment `holdQuest`
   * wrote, in Markdown. Only on a list read (`getQuests`), and absent when
   * that comment cannot be found.
   */
  heldReason: z.string().optional(),
  /**
   * What the update that answers this changed (#Q6591). Only on
   * `updateQuestById`'s answer.
   */
  changes: z.array(questChangeSchema).optional(),
});

/**
 * Quest entity + server-computed metadata. The four bot signatures the row
 * stores are answered resolved for the reader (#E251), never as stored: they
 * carry a job id. A list resolves `agentBot` alone.
 */
export const questResourceSchema = quests.schema
  .omit({
    createdByBot: true,
    completedByBot: true,
    agentBot: true,
    history: true,
  })
  .extend({
    createdByBot: signedBotSchema.optional(),
    completedByBot: signedBotSchema.optional(),
    agentBot: signedBotSchema.optional(),
    history: z
      .array(
        quests.schema.shape.history
          .unwrap()
          .element.omit({ bot: true })
          .extend({ bot: signedBotSchema.optional() }),
      )
      .default([]),
    metadata: questMetadataSchema,
  });

export type QuestResource = Infer<typeof questResourceSchema>;

/**
 * Lifecycle status of a quest, derived from its timestamp columns by
 * {@link QuestResourceMapper.questStatus}.
 */
export type QuestStatus = Infer<typeof questStatusSchema>;
