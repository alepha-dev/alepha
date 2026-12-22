import { type Infer, z } from "alepha";

import { codeRevisionSchema } from "./codeRevisionSchema.ts";

/**
 * Every file's path at a revision (#E257): the tree beside the page and the
 * go-to-file palette, which both need all of them at once.
 */
export const codePathsSchema = z.object({
  revision: codeRevisionSchema,
  paths: z.array(z.string()),
  /**
   * The repository holds more files than are listed.
   */
  truncated: z.boolean(),
  /**
   * The files the latest commits changed, newest first.
   */
  recent: z.array(z.string()),
});

export type CodePaths = Infer<typeof codePathsSchema>;
