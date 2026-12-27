import { type Infer, z } from "alepha";

import { releaseContentQuestSchema } from "./releaseContentQuestSchema.ts";

/**
 * What a release holds, without its epics' quests: each epic's two counts,
 * and the quests attached outside of them.
 */
export const releaseOutlineSchema = z.object({
  epics: z.array(
    z.object({
      number: z.integer(),
      title: z.string(),
      status: z.string(),
      completed: z.integer(),
      total: z.integer(),
    }),
  ),
  looseQuests: z.array(
    releaseContentQuestSchema.pick({
      shortId: true,
      title: true,
      area: true,
      priority: true,
      completedAt: true,
    }),
  ),
});

export type ReleaseOutlineResource = Infer<typeof releaseOutlineSchema>;
