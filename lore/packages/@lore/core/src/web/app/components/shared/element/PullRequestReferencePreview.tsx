import { Badge } from "@alepha/ui";
import { useClient, useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { GitBranch } from "lucide-react";

import type { PullRequestController } from "../../../../../api/controllers/PullRequestController.ts";
import type { PullRequestRef } from "../../../../../api/schemas/pullRequestRefSchema.ts";
import { formatReference } from "../../../../../schemas/typedReference.ts";
import type { WikiLinkPreviewProps } from "../../../registries/ElementReferenceRegistry.ts";
import WikiLinkPreviewState from "./WikiLinkPreviewState.tsx";

export interface PullRequestReferencePreviewProps extends WikiLinkPreviewProps {}

/**
 * Hover preview card for a `#PR<number>` link (#Q5696): title, state,
 * checks/review summary, branches, and author.
 */
const PullRequestReferencePreview = (
  props: PullRequestReferencePreviewProps,
) => {
  const { tr } = useI18n();
  const prApi = useClient<PullRequestController>();
  const number = Number.parseInt(props.id, 10);

  const { data: pr, loading } = useQuery<PullRequestRef>(
    {
      key: ["wikilink-preview", "pull_request", props.projectId, number],
      enabled: props.projectId > 0 && Number.isFinite(number) && number > 0,
      staleTime: [5, "minutes"],
      handler: () =>
        prApi.getPullRequestRef({
          params: { projectId: props.projectId, number },
        }),
      onError: () => {},
    },
    [prApi, props.projectId, number],
  );

  if (loading || !pr) return <WikiLinkPreviewState loading={loading} />;

  return (
    <div className="flex flex-col gap-1.5" data-testid="pr-reference-preview">
      <div className="flex items-baseline gap-2">
        <span className="text-muted-foreground shrink-0 font-mono text-xs">
          {formatReference("pull_request", pr.number)}
        </span>
        <span className="text-sm font-semibold">{pr.title}</span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge
          variant="tint"
          tone={STATE_TONE[pr.state]}
          className="h-4 px-1.5 text-[10px]"
        >
          {tr(STATE_LABEL[pr.state])}
        </Badge>
        {pr.checks !== "none" && (
          <Badge
            variant="tint"
            tone={CHECKS_TONE[pr.checks]}
            className="h-4 px-1.5 text-[10px]"
          >
            {tr(CHECKS_LABEL[pr.checks])}
          </Badge>
        )}
        {pr.review !== "none" && (
          <Badge
            variant="tint"
            tone={REVIEW_TONE[pr.review]}
            className="h-4 px-1.5 text-[10px]"
          >
            {tr(REVIEW_LABEL[pr.review])}
          </Badge>
        )}
      </div>
      <div className="text-muted-foreground flex flex-wrap items-center gap-1.5 text-xs">
        <span className="inline-flex max-w-52 items-center gap-1 truncate font-mono text-[11px]">
          <GitBranch className="size-3 shrink-0" />
          <span className="truncate">
            {pr.headRef} → {pr.baseRef}
          </span>
        </span>
        {pr.authorLogin && <span>· @{pr.authorLogin}</span>}
      </div>
    </div>
  );
};

export default PullRequestReferencePreview;

const STATE_TONE = {
  open: "success",
  draft: "neutral",
  merged: "violet",
  closed: "danger",
} as const;

const CHECKS_TONE = {
  passing: "success",
  failing: "danger",
  pending: "warning",
} as const;

const STATE_LABEL = {
  open: "pullRequest.state.open",
  draft: "pullRequest.state.draft",
  merged: "pullRequest.state.merged",
  closed: "pullRequest.state.closed",
} as const;

const CHECKS_LABEL = {
  passing: "pullRequest.checks.passing",
  failing: "pullRequest.checks.failing",
  pending: "pullRequest.checks.pending",
} as const;

const REVIEW_LABEL = {
  approved: "pullRequest.review.approved",
  changes_requested: "pullRequest.review.changes",
  requested: "pullRequest.review.requested",
} as const;

const REVIEW_TONE = {
  approved: "success",
  changes_requested: "danger",
  requested: "warning",
} as const;
