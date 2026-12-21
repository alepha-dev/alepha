import { type Infer, z } from "alepha";

/**
 * The bot that made a write, as a reader is answered it (#E251): resolved at
 * read time from a stored `botSignatureSchema` by `BotSignatures.resolve`, so
 * a renamed bot reads right everywhere.
 */
export const signedBotSchema = z.object({
  /**
   * What a message mentions. Absent for a deleted project bot.
   */
  handle: z.string().optional(),
  name: z.string(),
  /**
   * The pixel sprite it is drawn with, a name `BotSprites` knows.
   */
  sprite: z.string(),
  /**
   * The job it worked in. Absent for a reader who may not open that job,
   * and once the job no longer exists.
   */
  jobId: z.uuid().optional(),
});

export type SignedBot = Infer<typeof signedBotSchema>;
