import { z } from "alepha";

/**
 * A pull request as `quest_get` and `epic_get` hand one out: read-only
 * history from before Quest Flow (#E246), with no live state.
 */
export const pullRequestRefSchema = z.object({
  url: z.string().describe("The pull request's page, the link to open."),
  number: z.integer().optional(),
  repo: z.string().optional(),
  title: z.string().optional(),
  at: z.datetime().describe("When it was recorded, not when it was opened."),
});

/**
 * A stored trail as the tools hand it out: without `by`, like a commit.
 */
export const pullRequestRefsOf = (
  trail:
    | Array<{
        url: string;
        number?: number;
        repo?: string;
        title?: string;
        at: string;
      }>
    | undefined,
) =>
  (trail ?? []).map((pr) => ({
    url: pr.url,
    number: pr.number,
    repo: pr.repo,
    title: pr.title,
    at: pr.at,
  }));
