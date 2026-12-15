import { type Infer, z } from "alepha";

/**
 * A model price row as Admin writes it (#Q5136): dollars per million
 * tokens, and per request for a model billed that way.
 */
export const modelPriceInputSchema = z.object({
  model: z.string().trim().min(1).max(128),
  aliases: z.array(z.string().trim().min(1).max(128)).max(32).optional(),
  inputPerMTok: z.number().min(0),
  outputPerMTok: z.number().min(0),
  cacheReadPerMTok: z.number().min(0).optional(),
  cacheWritePerMTok: z.number().min(0).optional(),
  perRequest: z.number().min(0).optional(),
});

export type ModelPriceInput = Infer<typeof modelPriceInputSchema>;
