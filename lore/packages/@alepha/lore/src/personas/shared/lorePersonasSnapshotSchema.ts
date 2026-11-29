import { type Infer, z } from "alepha";

import { lorePersonaSchema } from "./lorePersonaSchema.ts";

/**
 * `LORE_PERSONAS`: the personas a public demo copy shows as login cards
 * (#E186), written by Lore at deploy. At most 5,000 characters as JSON,
 * the cap of a value of the copy's secret set: Lore refuses the deploy
 * rather than truncate it.
 */
export const lorePersonasSnapshotSchema = z.object({
  v: z.literal(1),
  personas: z.array(lorePersonaSchema),
});

export type LorePersonasSnapshot = Infer<typeof lorePersonasSnapshotSchema>;
