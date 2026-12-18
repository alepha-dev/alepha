import { projectParamsSchema } from "@lore/core/schemas";
import { z } from "alepha";

import { CODE_COMMIT_STATUS_STATES } from "../../api/schemas/codeCommitStatusStateSchema.ts";
import { CODE_DIFF_SIDES } from "../../api/schemas/codeDiffSideSchema.ts";
import { CODE_MERGE_STRATEGIES } from "../../api/schemas/codeMergeStrategySchema.ts";
import { CODE_PULL_REQUEST_STATES } from "../../api/schemas/codePullRequestStateSchema.ts";
import { CODE_PULL_REQUEST_REVIEW_STATES } from "../../api/schemas/codeReviewStateSchema.ts";
import { gitRepositorySlugSchema } from "../../api/schemas/gitRepositorySlugSchema.ts";

/**
 * Parameter schemas for Lore's 10 pull request and commit status MCP tools
 * (#Q5444, #E225), 1:1 with `lore pr` and `lore code status`.
 */
const repo = gitRepositorySlugSchema
  .describe(
    "The repository. Defaults to the one named like the project, else the project's only one.",
  )
  .optional();

const prNumber = z
  .integer()
  .min(1)
  .describe("The pull request number within the repository.");

export const prCreateParamsSchema = projectParamsSchema
  .extend({
    repo,
    title: z.string().min(1).max(500).describe("The pull request title."),
    head: z
      .string()
      .min(1)
      .max(255)
      .describe("The source branch containing the changes."),
    base: z
      .string()
      .min(1)
      .max(255)
      .describe("The target branch. Defaults to the repository default branch.")
      .optional(),
    body: z
      .string()
      .max(65_536)
      .describe("Optional markdown description.")
      .optional(),
    draft: z
      .boolean()
      .describe("Open as a draft pull request. Defaults to false.")
      .optional(),
  })
  .strict();

export const prGetParamsSchema = projectParamsSchema
  .extend({
    repo,
    number: prNumber,
    diff: z
      .boolean()
      .describe(
        "Include the unified diff against the merge base (bounded to 512 KiB).",
      )
      .optional(),
  })
  .strict();

export const prListParamsSchema = projectParamsSchema
  .extend({
    repo,
    state: z
      .enum([...CODE_PULL_REQUEST_STATES, "all"])
      .describe("Filter by state: open, draft, merged, closed, or all.")
      .optional(),
    head: z
      .string()
      .max(255)
      .describe("Filter by head branch name.")
      .optional(),
    base: z
      .string()
      .max(255)
      .describe("Filter by base branch name.")
      .optional(),
    author: z.uuid().describe("Filter by author user id.").optional(),
    limit: z
      .integer()
      .min(1)
      .max(200)
      .describe("Maximum pull requests to return (1-200). Defaults to 50.")
      .optional(),
    offset: z
      .integer()
      .min(0)
      .describe("Pagination offset. Defaults to 0.")
      .optional(),
  })
  .strict();

export const prUpdateParamsSchema = projectParamsSchema
  .extend({
    repo,
    number: prNumber,
    title: z.string().min(1).max(500).describe("New title.").optional(),
    body: z.string().max(65_536).describe("New markdown body.").optional(),
    base: z.string().min(1).max(255).describe("New base branch.").optional(),
  })
  .strict();

export const prReadyParamsSchema = projectParamsSchema
  .extend({
    repo,
    number: prNumber,
    draft: z
      .boolean()
      .describe("Set true to convert back to draft. Defaults to false (ready).")
      .optional(),
  })
  .strict();

export const prCommentParamsSchema = projectParamsSchema
  .extend({
    repo,
    number: prNumber,
    body: z
      .string()
      .min(1)
      .max(65_536)
      .describe(
        "Comment markdown body. Required unless resolving/unresolving an existing commentId.",
      )
      .optional(),
    path: z
      .string()
      .min(1)
      .max(4096)
      .describe("File path for an inline diff comment.")
      .optional(),
    side: z
      .enum(CODE_DIFF_SIDES)
      .describe("Diff side for an inline comment: old or new.")
      .optional(),
    line: z
      .integer()
      .min(1)
      .describe("1-based line number for an inline comment.")
      .optional(),
    parentId: z
      .uuid()
      .describe("Root comment id to reply to in a thread.")
      .optional(),
    commentId: z
      .uuid()
      .describe("Existing root comment id to resolve or unresolve.")
      .optional(),
    resolved: z
      .boolean()
      .describe("Set true to resolve or false to unresolve commentId.")
      .optional(),
  })
  .strict();

export const prReviewParamsSchema = projectParamsSchema
  .extend({
    repo,
    number: prNumber,
    state: z
      .enum(CODE_PULL_REQUEST_REVIEW_STATES)
      .describe("Review verdict: approved, changes_requested, or commented."),
    body: z
      .string()
      .max(65_536)
      .describe("Optional review summary body.")
      .optional(),
  })
  .strict();

export const prCloseParamsSchema = projectParamsSchema
  .extend({
    repo,
    number: prNumber,
    reopen: z
      .boolean()
      .describe("Set true to reopen a closed pull request. Defaults to false.")
      .optional(),
  })
  .strict();

export const prMergeParamsSchema = projectParamsSchema
  .extend({
    repo,
    number: prNumber,
    strategy: z
      .enum(CODE_MERGE_STRATEGIES)
      .describe("Merge strategy: ff (default) or squash.")
      .optional(),
    expectedHeadSha: z
      .string()
      .min(40)
      .max(40)
      .describe("Guard merge on the expected 40-character head commit sha.")
      .optional(),
    deleteBranch: z
      .boolean()
      .describe("Delete the head branch after merging.")
      .optional(),
    commitMessage: z
      .string()
      .max(10_000)
      .describe("Optional squash commit message.")
      .optional(),
  })
  .strict();

export const codeStatusSetParamsSchema = projectParamsSchema
  .extend({
    repo,
    sha: z
      .string()
      .min(40)
      .max(40)
      .describe("Full 40-character commit sha to record the status on."),
    context: z
      .string()
      .min(1)
      .max(200)
      .describe("Status check context name (e.g. ci/verify)."),
    state: z
      .enum(CODE_COMMIT_STATUS_STATES)
      .describe("Status state: pending, passing, or failing."),
    description: z
      .string()
      .max(500)
      .describe("Short human-readable summary.")
      .optional(),
    targetUrl: z
      .string()
      .max(1000)
      .describe("Optional http(s) URL linking to build logs.")
      .optional(),
  })
  .strict();
