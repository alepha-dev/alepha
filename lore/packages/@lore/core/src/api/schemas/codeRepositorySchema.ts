import { type Infer, z } from "alepha";

/**
 * A repository a code account reaches (#Q4971), as a picker lists it.
 */
export const codeRepositorySchema = z.object({
  id: z.integer(),
  fullPath: z.string(),
  owner: z.string(),
  name: z.string(),
  defaultBranch: z.string(),
  private: z.boolean(),
  push: z.boolean(),
  webUrl: z.string(),
});

export type CodeRepository = Infer<typeof codeRepositorySchema>;
