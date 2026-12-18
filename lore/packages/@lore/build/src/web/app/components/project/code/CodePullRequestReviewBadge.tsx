import { Badge } from "@alepha/ui";
import type { PULL_REQUEST_REVIEWS } from "@lore/core/schemas";
import { useI18n } from "alepha/react/i18n";
import { Check, MessageSquareWarning } from "lucide-react";

export interface CodePullRequestReviewBadgeProps {
  review: (typeof PULL_REQUEST_REVIEWS)[number];
}

/**
 * Rollup review verdict badge for a Lore pull request.
 */
const CodePullRequestReviewBadge = (props: CodePullRequestReviewBadgeProps) => {
  const { tr } = useI18n();

  if (props.review === "approved") {
    return (
      <Badge variant="tint" tone="success" data-testid="pr-review-badge">
        <Check className="size-3.5" aria-hidden />
        {tr("code.pr.review.approved")}
      </Badge>
    );
  }
  if (props.review === "changes_requested") {
    return (
      <Badge variant="tint" tone="danger" data-testid="pr-review-badge">
        <MessageSquareWarning className="size-3.5" aria-hidden />
        {tr("code.pr.review.changesRequested")}
      </Badge>
    );
  }
  return null;
};

export default CodePullRequestReviewBadge;
