import { type Infer, z } from "alepha";

/**
 * Payload for manual dispatch of a Lore CI pipeline (#E231, #Q5507).
 */
export const ciDispatchSchema = z.object({
  ref: z.string().min(1).max(255).optional(),
  inputs: z.record(z.string(), z.union([z.string(), z.boolean()])).optional(),
});

export type CiDispatch = Infer<typeof ciDispatchSchema>;
