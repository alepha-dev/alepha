import { type Infer, z } from "alepha";

/**
 * The kinds of change a Conventional Commit subject may claim (`feat`,
 * `fix`...). Any other word before a colon is prose.
 */
export const codeCommitTypeSchema = z.enum([
  "feat",
  "fix",
  "docs",
  "style",
  "refactor",
  "perf",
  "test",
  "build",
  "ci",
  "chore",
  "revert",
]);

export type CodeCommitType = Infer<typeof codeCommitTypeSchema>;
