import { z } from "alepha";

/**
 * The pull requests nothing moves (#Q5203, #Q5205), as `job_stalled`,
 * `lore job stalled` and the project's landing read them: each with why,
 * oldest first.
 */
export const stalledPullRequestsResponseSchema = z.object({
  items: z.array(
    z.object({
      number: z.integer().describe("The pull request's number."),
      title: z.string(),
      url: z.string(),
      state: z.string().describe("`open` or `draft`."),
      why: z
        .enum(["unfinished", "failed", "idle", "workflows"])
        .describe(
          "`unfinished`: a job's draft its job left, none after it; `failed`: a job's pull request whose job did not succeed; `idle`: ready, yet no wait armed and no batch open; `workflows`: modifies `.github/workflows/` while the GitHub App installation lacks workflows write permission.",
        ),
      reason: z
        .string()
        .optional()
        .describe("The job's own reason, when it gave one."),
      jobId: z.uuid().optional().describe("The job behind it, if any."),
      checks: z.string().optional(),
      mergeableState: z.string().optional(),
      since: z.string().describe("Since when nothing moved."),
    }),
  ),
});
