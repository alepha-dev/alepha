import { type Infer, z } from "alepha";

const moveProject = z.object({
  id: z.integer(),
  title: z.string(),
  slug: z.string().optional(),
});

/**
 * What a move of an app to another project took with it.
 */
export const appMoveResultSchema = z.object({
  app: z.string(),
  /**
   * Its copies, by environment. Their names, ids and sigils are unchanged.
   */
  envs: z.array(z.string()),
  from: moveProject,
  to: moveProject,
  artifacts: z.integer(),
  /**
   * Builds the target already held under the same tag, which keep the
   * target's row.
   */
  artifactsKept: z.integer(),
  errors: z.integer(),
});

export type AppMoveResult = Infer<typeof appMoveResultSchema>;
