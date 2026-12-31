import { type Infer, z } from "alepha";

import { searchHitSchema } from "./searchHitSchema.ts";

/**
 * What a search over every project of the caller answers: each project that
 * has hits, with its own ranked ones. Which project comes first is the
 * reader's to decide: Home orders its projects by last activity.
 */
export const searchAllResourceSchema = z.object({
  projects: z.array(
    z.object({ projectId: z.integer(), hits: z.array(searchHitSchema) }),
  ),
});

export type SearchAllResource = Infer<typeof searchAllResourceSchema>;
