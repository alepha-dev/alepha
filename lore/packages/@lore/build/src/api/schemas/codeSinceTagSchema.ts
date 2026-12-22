import { type Infer, z } from "alepha";

import { codeDiffStatSchema } from "./codeDiffStatSchema.ts";
import { codeTagSchema } from "./codeTagSchema.ts";

/**
 * What a revision has that its latest tag does not (#E257).
 */
export const codeSinceTagSchema = z.object({
  /**
   * The newest tag in the revision's history; absent without one.
   */
  tag: codeTagSchema.optional(),
  /**
   * The commits since that tag, or the whole history without one.
   */
  commits: z.integer(),
  diff: codeDiffStatSchema.optional(),
});

export type CodeSinceTag = Infer<typeof codeSinceTagSchema>;
