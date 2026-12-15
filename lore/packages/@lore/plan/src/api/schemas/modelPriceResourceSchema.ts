import { type Infer, z } from "alepha";

/**
 * A model price row as Admin reads it (#Q5136).
 */
export const modelPriceResourceSchema = z.object({
  id: z.uuid(),
  createdAt: z.datetime(),
  updatedAt: z.datetime(),
  model: z.string(),
  aliases: z.array(z.string()),
  inputPerMTok: z.number(),
  outputPerMTok: z.number(),
  cacheReadPerMTok: z.number().optional(),
  cacheWritePerMTok: z.number().optional(),
  perRequest: z.number().optional(),
});

export type ModelPriceResource = Infer<typeof modelPriceResourceSchema>;
