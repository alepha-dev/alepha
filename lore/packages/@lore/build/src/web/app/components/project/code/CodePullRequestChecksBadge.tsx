import { Badge } from "@alepha/ui";
import type { PULL_REQUEST_CHECKS } from "@lore/core/schemas";
import { useI18n } from "alepha/react/i18n";
import { CheckCircle2, Clock, XCircle } from "lucide-react";

export interface CodePullRequestChecksBadgeProps {
  checks: (typeof PULL_REQUEST_CHECKS)[number];
  showNone?: boolean;
}

/**
 * Rollup checks status badge for a Lore pull request.
 */
const CodePullRequestChecksBadge = (props: CodePullRequestChecksBadgeProps) => {
  const { tr } = useI18n();

  if (props.checks === "passing") {
    return (
      <Badge variant="tint" tone="success" data-testid="pr-checks-badge">
        <CheckCircle2 className="size-3.5" aria-hidden />
        {tr("code.pr.checks.passing")}
      </Badge>
    );
  }
  if (props.checks === "failing") {
    return (
      <Badge variant="tint" tone="danger" data-testid="pr-checks-badge">
        <XCircle className="size-3.5" aria-hidden />
        {tr("code.pr.checks.failing")}
      </Badge>
    );
  }
  if (props.checks === "pending") {
    return (
      <Badge variant="tint" tone="warning" data-testid="pr-checks-badge">
        <Clock className="size-3.5" aria-hidden />
        {tr("code.pr.checks.pending")}
      </Badge>
    );
  }
  if (!props.showNone) return null;
  return (
    <Badge variant="outline" data-testid="pr-checks-badge">
      {tr("code.pr.checks.none")}
    </Badge>
  );
};

export default CodePullRequestChecksBadge;
