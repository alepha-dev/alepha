import { codeProviderSchema } from "@lore/core/schemas";
import { type Infer, z } from "alepha";

/**
 * One pull request recorded against a quest or an epic (#Q3707), before
 * Quest Flow: read-only history (#E246). Nothing writes it any more; Lore
 * lands branches, not pull requests.
 *
 * `url` is the identity and the link target, both: the rail and the epic
 * page link the URL as recorded, where a sha is linked from the project's
 * repository URL (#Q4217). `number`, `repo` and `title` are what a reader
 * sees in its place, all optional because a bare URL is already useful.
 */
export const pullRequestSchema = z.object({
  /**
   * The pull request's page, e.g.
   * `https://github.com/alepha-dev/alepha/pull/118`. Deduped on, ignoring
   * case and a trailing slash.
   */
  url: z.string().max(500),
  /**
   * Its number on the forge, when the caller has it.
   */
  number: z.integer().optional(),
  /**
   * e.g. `alepha-dev/alepha`. Free text; Lore never resolves it.
   */
  repo: z.string().max(200).optional(),
  /**
   * Its title, when the caller has it.
   */
  title: z.string().max(500).optional(),
  at: z.datetime(),
  /**
   * Who recorded it; absent when GitHub's webhook attached it and its author
   * maps to no member (#Q4367).
   */
  by: z.uuid().optional(),
  /**
   * The forge whose webhook attached it, `github` (#Q4367) or `gitlab`
   * (#E208); absent when somebody recorded it.
   */
  source: codeProviderSchema.optional(),
});

export type PullRequest = Infer<typeof pullRequestSchema>;
