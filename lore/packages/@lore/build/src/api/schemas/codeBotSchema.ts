import { type Infer, z } from "alepha";

/**
 * The bot a commit's author is (#E257): the one the quest's job ran as when
 * Lore knows it, else the name git recorded.
 */
export const codeBotSchema = z.object({
  name: z.text({ maxLength: 500 }),
  /**
   * Its pixel sprite, a name `BotSprites` knows.
   */
  sprite: z.text({ maxLength: 100 }).optional(),
  /**
   * The job it worked in, for a reader who may open it.
   */
  jobId: z.uuid().optional(),
});

export type CodeBot = Infer<typeof codeBotSchema>;
