/**
 * One line of a `get`'s pull request section: the pull requests a quest or
 * an epic shipped through before Quest Flow, kept as read-only history.
 */
export const pullRequestLineOf = (pr: {
  url: string;
  number?: number;
  title?: string;
  state?: string;
  checks?: string;
}): string =>
  [
    pr.number ? `#${pr.number}` : undefined,
    pr.state
      ? `[${pr.state}${pr.checks && pr.checks !== "none" ? `, checks ${pr.checks}` : ""}]`
      : undefined,
    pr.title,
    pr.url,
  ]
    .filter(Boolean)
    .join("  ");
