import { type Infer, z } from "alepha";

/**
 * Which bot made a write, stored beside the account whose rights it used
 * (#E251): one bot and one job.
 *
 * - `{ handle, jobId }` for a built-in bot (`BuiltinBotRegistry`).
 * - `{ botId, jobId }` for a project's own bot. Its handle is not stored: a
 *   deleted bot loses it, and a built-in may reserve it later.
 *
 * Never both, and never written by hand: `BotSignatures.current` reads it
 * from the key behind the request.
 *
 * ⚠️ The stored shape only. No request body and no tool parameter accepts
 * it, and no response answers it: a reader receives a `signedBotSchema`,
 * whose job id is there only for one who may open that job.
 */
export const botSignatureSchema = z.object({
  /**
   * A built-in bot's handle.
   */
  handle: z.text({ maxLength: 40 }).optional(),
  /**
   * A project bot's id.
   */
  botId: z.uuid().optional(),
  /**
   * The host job whose key made the write.
   */
  jobId: z.uuid(),
});

export type BotSignature = Infer<typeof botSignatureSchema>;
