import { type Infer, z } from "alepha";

/**
 * The source a repository vendors with `alepha vendor sync` (#E277), as the
 * last check found it: what `.vendor/vendor.json` names, and how far that is
 * behind. One per repository, since its packages share one commit.
 */
export const codeVendoredSourceSchema = z.object({
  /**
   * `https://github.com/<owner>/<name>`. Absent when the file names an
   * address Lore does not read: it may hold a token.
   */
  remote: z.string().optional(),
  /**
   * What the project follows: `latest` (the last commit of `branch`),
   * `release`, or one version.
   */
  tag: z.string().optional(),
  branch: z.string().optional(),
  /**
   * The folders of `.vendor` that hold a `package.json`.
   */
  packages: z.array(z.string()),
  current: z
    .object({
      commit: z.string(),
      /**
       * The release the commit is, when it is one.
       */
      version: z.string().optional(),
    })
    .optional(),
  /**
   * What `tag` gives. For an exact version, the newest release.
   */
  target: z
    .object({ commit: z.string(), version: z.string().optional() })
    .optional(),
  /**
   * `range`: the next sync moves it. `latest`: an exact version, and a newer
   * release is out.
   */
  update: z.enum(["range", "latest", "same", "unknown"]),
  /**
   * Why `update` is unknown. `source`: the file names something Lore does not
   * read. `unanswered`: GitHub did not answer, or not within the limits.
   * `missing`: the remote has no such commit, branch or release.
   */
  unknown: z.enum(["source", "unanswered", "missing"]).optional(),
  /**
   * The commits between the current one and the target.
   */
  commits: z.integer(),
  /**
   * When the first of what it missed came out.
   */
  behindSince: z.datetime().optional(),
  /**
   * What it missed, newest first: commits for `latest`, releases otherwise.
   * At most a hundred of `missedTotal`.
   */
  missed: z.array(
    z.object({
      commit: z.string(),
      at: z.datetime(),
      /**
       * A commit's first line.
       */
      subject: z.string().optional(),
      /**
       * A release's version.
       */
      version: z.string().optional(),
    }),
  ),
  missedTotal: z.integer(),
  /**
   * When GitHub was last read, which is not when npm was.
   */
  checkedAt: z.datetime().optional(),
});

export type CodeVendoredSource = Infer<typeof codeVendoredSourceSchema>;
