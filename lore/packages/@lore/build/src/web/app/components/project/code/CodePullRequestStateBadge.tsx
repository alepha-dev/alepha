import { Badge } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import {
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
} from "lucide-react";

import type { CodePullRequestState } from "../../../../../api/schemas/codePullRequestStateSchema.ts";

export interface CodePullRequestStateBadgeProps {
  state: CodePullRequestState;
}

/**
 * Pill badge showing a Lore pull request's lifecycle state (`open`, `draft`,
 * `merged`, `closed`).
 */
const CodePullRequestStateBadge = (props: CodePullRequestStateBadgeProps) => {
  const { tr } = useI18n();

  if (props.state === "open") {
    return (
      <Badge variant="tint" tone="success" data-testid="pr-state-badge">
        <GitPullRequest className="size-3.5" aria-hidden />
        {tr("code.pr.state.open")}
      </Badge>
    );
  }
  if (props.state === "draft") {
    return (
      <Badge variant="tint" tone="neutral" data-testid="pr-state-badge">
        <GitPullRequestDraft className="size-3.5" aria-hidden />
        {tr("code.pr.state.draft")}
      </Badge>
    );
  }
  if (props.state === "merged") {
    return (
      <Badge variant="tint" tone="info" data-testid="pr-state-badge">
        <GitMerge className="size-3.5" aria-hidden />
        {tr("code.pr.state.merged")}
      </Badge>
    );
  }
  return (
    <Badge variant="tint" tone="danger" data-testid="pr-state-badge">
      <GitPullRequestClosed className="size-3.5" aria-hidden />
      {tr("code.pr.state.closed")}
    </Badge>
  );
};

export default CodePullRequestStateBadge;
