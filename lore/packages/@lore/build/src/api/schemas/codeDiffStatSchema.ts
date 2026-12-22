import { type Infer, z } from "alepha";

/**
 * Every file two revisions differ by, with its lines added and deleted and
 * no hunk (#E257): the changed files' tree and the totals, which a diff read
 * page by page cannot give.
 */
export const codeDiffStatSchema = z.object({
  files: z.array(
    z.object({
      path: z.string(),
      oldPath: z.string().optional(),
      kind: z.enum(["added", "modified", "deleted", "renamed"]),
      /**
       * A lockfile, a minified bundle: nobody reads it unasked.
       */
      generated: z.boolean(),
      additions: z.integer(),
      deletions: z.integer(),
    }),
  ),
  additions: z.integer(),
  deletions: z.integer(),
  /**
   * More files changed than are listed.
   */
  partial: z.boolean(),
});

export type CodeDiffStat = Infer<typeof codeDiffStatSchema>;
