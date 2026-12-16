import { type Infer, z } from "alepha";

import { lorePersonaSchema } from "./lorePersonaSchema.ts";

/**
 * `LORE_PERSONAS`: the personas a local build shows as login cards
 * (#E186), in `local` mode only: set by Lore's test and explore runs on
 * the build they start, never written into a deployed copy (#Q5259).
 */
export const lorePersonasSnapshotSchema = z.object({
  v: z.literal(1),
  personas: z.array(lorePersonaSchema),
});

export type LorePersonasSnapshot = Infer<typeof lorePersonasSnapshotSchema>;
