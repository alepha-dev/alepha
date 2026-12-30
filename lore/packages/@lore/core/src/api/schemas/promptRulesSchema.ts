import { type Infer, z } from "alepha";

/**
 * A prompt's rules folio as the API answers it (#Q6670): what is linked, and
 * the text a run would carry or why it cannot be read. A caller without
 * `folio:read` gets the number at most.
 */
export const promptRulesSchema = z.object({
  /**
   * The folio's number; absent once it is in this project no more.
   */
  number: z.integer().optional(),
  title: z.string().max(200).optional(),
  /**
   * Why runs and copies of the prompt are refused until the folio is fixed.
   */
  reason: z.string().optional(),
  /**
   * Answered for one prompt, never in the list.
   */
  text: z.string().optional(),
});

export type PromptRules = Infer<typeof promptRulesSchema>;
