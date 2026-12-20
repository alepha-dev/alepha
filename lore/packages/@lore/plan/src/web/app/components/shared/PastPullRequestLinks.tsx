import { cn, textLinkUnderlineClassName } from "@alepha/ui";

import type { PullRequest } from "../../../../api/schemas/pullRequestSchema.ts";

export interface PastPullRequestLinksProps {
  pullRequests: Array<Pick<PullRequest, "url" | "number" | "title">>;
  /**
   * `end` in the quest rail, whose values are right-aligned; `start` on the
   * epic page's aside.
   */
  align?: "start" | "end";
}

/**
 * The pull requests a completed quest or epic shipped through before Quest
 * Flow (#E246): read-only history, each a plain link to the URL it was
 * recorded with. `#118` when the number was recorded, the URL without its
 * scheme otherwise; a URL that is not http or https renders as text.
 */
const PastPullRequestLinks = (props: PastPullRequestLinksProps) => (
  <span
    className={cn(
      "flex min-w-0 flex-wrap gap-x-2 gap-y-0.5",
      props.align === "start" ? "justify-start" : "justify-end",
    )}
  >
    {props.pullRequests.map((pr) => {
      const label =
        pr.number !== undefined
          ? `#${pr.number}`
          : pr.url.replace(/^https?:\/\//i, "");
      return /^https?:\/\//i.test(pr.url) ? (
        <a
          key={pr.url}
          href={pr.url}
          target="_blank"
          rel="noopener noreferrer"
          title={pr.title}
          className={cn("truncate font-mono", textLinkUnderlineClassName)}
        >
          {label}
        </a>
      ) : (
        <span key={pr.url} title={pr.title} className="truncate font-mono">
          {label}
        </span>
      );
    })}
  </span>
);

export default PastPullRequestLinks;
