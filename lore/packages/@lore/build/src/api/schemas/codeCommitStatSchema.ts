import { type Infer, z } from "alepha";

/**
 * What a commit changed against its first parent, in files and lines.
 */
export const codeCommitStatSchema = z.object({
  sha: z.text({ minLength: 40, maxLength: 40 }),
  files: z.integer(),
  additions: z.integer(),
  deletions: z.integer(),
});

export type CodeCommitStat = Infer<typeof codeCommitStatSchema>;
