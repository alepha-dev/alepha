import {
  Badge,
  cn,
  textLinkClassName,
  textLinkUnderlineClassName,
} from "@alepha/ui";
import type { HostJobController } from "@lore/core/api";
import type { HostJobResource, PullRequestState } from "@lore/core/schemas";
import type { I18n } from "@lore/core/web";
import { useClient, useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { CircleX, ExternalLink, GitBranch } from "lucide-react";
import { useState } from "react";

export interface ProjectJobPullRequestsProps {
  job: HostJobResource;
}

/**
 * The job's pull requests on its page (#Q4369): number, title, branch and a
 * link to GitHub; state, the failing checks by name with their runs, the
 * review, and whether it is behind its base or in conflict when GitHub said
 * so. Read from Lore's rows, never from GitHub.
 *
 * A pull request moves mostly after its job ended (checks, review, merge),
 * so this keeps its own light poll: every 30 s while one shown is open or a
 * draft, paused on a hidden tab, stopped once each is merged or closed.
 */
const ProjectJobPullRequests = (props: ProjectJobPullRequestsProps) => {
  const { tr } = useI18n<I18n, "en">();
  const api = useClient<HostJobController>();
  const [live, setLive] = useState(
    (props.job.pullRequests ?? []).some(ProjectJobPullRequests.open),
  );
  const read = useQuery(
    {
      key: ["job-pull-requests", props.job.id],
      handler: async () => {
        const job = await api.getJob({ params: { jobId: props.job.id } });
        const items = job.pullRequests ?? [];
        setLive(items.some(ProjectJobPullRequests.open));
        return items;
      },
      enabled: live,
      runEvery: live ? 30_000 : undefined,
      onError: () => {},
    },
    // `runEvery` is read on each render, so `live` stays out of the deps.
    [api, props.job.id],
  );
  const items = read.data ?? props.job.pullRequests ?? [];
  if (items.length === 0) return null;
  const shared = /^lore\/q\d+$/.test(props.job.input.source?.branch ?? "");

  return (
    <span
      className="flex min-w-0 flex-col gap-3"
      data-testid="job-pull-requests"
    >
      {items.map((pr) => (
        <span key={pr.number} className="flex min-w-0 flex-col gap-1.5">
          {/* The number stays whole and the title ellipsizes on its right
              (#Q4695): the text sits in its own truncating span, since
              `truncate` on an inline-flex box never ellipsizes its bare
              text, and the full title is on hover. */}
          <a
            href={pr.url}
            target="_blank"
            rel="noopener noreferrer"
            title={`#${pr.number} ${pr.title}`}
            className="group flex min-w-0 items-center gap-1 font-medium"
            data-testid="job-pull-request-title"
          >
            <span className="shrink-0">#{pr.number}</span>{" "}
            <span
              className={cn(textLinkUnderlineClassName, "min-w-0 truncate")}
            >
              {pr.title}
            </span>
            <ExternalLink className="text-muted-foreground size-3 shrink-0" />
          </a>
          <span className="flex flex-wrap gap-1">
            <Badge
              variant="tint"
              tone={ProjectJobPullRequests.tone(pr)}
              data-testid="job-pull-request-state"
            >
              {pr.state === "merged"
                ? tr("pullRequest.state.merged")
                : pr.state === "closed"
                  ? tr("pullRequest.state.closed")
                  : pr.state === "draft"
                    ? tr("pullRequest.state.draft")
                    : pr.queued
                      ? tr("pullRequest.state.queued")
                      : tr("pullRequest.state.open")}
            </Badge>
            {pr.checks !== "none" && (
              <Badge
                variant="tint"
                tone={
                  pr.checks === "failing"
                    ? "danger"
                    : pr.checks === "passing"
                      ? "success"
                      : "warning"
                }
              >
                {pr.checks === "failing"
                  ? tr("pullRequest.checks.failing")
                  : pr.checks === "passing"
                    ? tr("pullRequest.checks.passing")
                    : tr("pullRequest.checks.pending")}
              </Badge>
            )}
            {pr.review !== "none" && (
              <Badge variant="tint" tone="neutral">
                {pr.review === "approved"
                  ? tr("pullRequest.review.approved")
                  : pr.review === "changes_requested"
                    ? tr("pullRequest.review.changes")
                    : tr("pullRequest.review.requested")}
              </Badge>
            )}
            {pr.state === "open" && pr.mergeableState === "behind" && (
              <Badge variant="tint" tone="warning">
                {tr("pullRequest.behind")}
              </Badge>
            )}
            {pr.state === "open" && pr.mergeableState === "dirty" && (
              <Badge variant="tint" tone="danger">
                {tr("pullRequest.conflict")}
              </Badge>
            )}
          </span>
          <span
            className="text-muted-foreground flex min-w-0 items-center gap-1 text-xs"
            title={`${pr.headRef} → ${pr.baseRef}`}
          >
            <GitBranch className="size-3 shrink-0" />
            <span className="min-w-0 truncate font-mono">
              {pr.headRef} → {pr.baseRef}
            </span>
          </span>
          {/* Failing checks as one labelled line (#Q4695): each name once,
              linked to its run, in the page's link colour rather than a
              column of red names. */}
          {pr.checks === "failing" && (pr.failingChecks ?? []).length > 0 && (
            <span
              className="flex min-w-0 items-start gap-1 text-xs"
              data-testid="job-pull-request-failing"
            >
              <CircleX className="text-danger-text mt-px size-3.5 shrink-0" />
              <span className="min-w-0">
                <span className="text-danger-text font-medium">
                  {tr("pullRequest.failing")}
                </span>{" "}
                {ProjectJobPullRequests.byName(pr.failingChecks ?? []).map(
                  (check, index) => (
                    <span key={check.id}>
                      {index > 0 && ", "}
                      {check.url ? (
                        <a
                          href={check.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className={textLinkClassName}
                        >
                          {check.name}
                        </a>
                      ) : (
                        <span className="text-muted-foreground">
                          {check.name}
                        </span>
                      )}
                    </span>
                  ),
                )}
              </span>
            </span>
          )}
        </span>
      ))}
      {shared && (
        <span className="text-muted-foreground text-xs">
          {tr("pullRequest.sharedByQuest")}
        </span>
      )}
    </span>
  );
};

/**
 * One check per name, the latest run's: the server keeps it so since
 * #Q4695, and a row written before still holds its duplicates.
 */
ProjectJobPullRequests.byName = <T extends { id: number; name: string }>(
  checks: T[],
): T[] => {
  const latest = new Map<string, T>();
  for (const check of checks) {
    const kept = latest.get(check.name);
    if (!kept || check.id > kept.id) latest.set(check.name, check);
  }
  return [...latest.values()];
};

ProjectJobPullRequests.open = (pr: PullRequestState): boolean =>
  pr.state === "open" || pr.state === "draft";

ProjectJobPullRequests.tone = (
  pr: PullRequestState,
): "violet" | "red" | "neutral" | "green" =>
  pr.state === "merged"
    ? "violet"
    : pr.state === "closed"
      ? "red"
      : pr.state === "draft"
        ? "neutral"
        : "green";

export default ProjectJobPullRequests;
