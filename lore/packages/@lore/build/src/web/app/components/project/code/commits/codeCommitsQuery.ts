import { type Infer, z } from "alepha";

import { codeCommitTypeSchema } from "../../../../../../api/schemas/codeCommitTypeSchema.ts";
import { codeHref } from "../codeHref.ts";

/**
 * How many commits the history reads at a time.
 */
export const CODE_COMMITS_PAGE = 50;

/**
 * What narrows the Commits page, in its URL. A value nobody can pick (an old
 * link, a typo) narrows nothing.
 */
export const codeCommitsQuerySchema = z.object({
  by: z.enum(["people", "bots"]).optional().catch(undefined),
  type: codeCommitTypeSchema.optional().catch(undefined),
});

export type CodeCommitsQuery = Infer<typeof codeCommitsQuerySchema>;

export const codeCommitsHref = (
  projectSlug: string,
  revision: string,
  path: string,
  query: CodeCommitsQuery,
): `/${string}` => {
  const search = new URLSearchParams();
  if (query.by) search.set("by", query.by);
  if (query.type) search.set("type", query.type);
  const tail = search.toString();
  return `${codeHref("commits", projectSlug, revision, path)}${tail ? `?${tail}` : ""}`;
};
