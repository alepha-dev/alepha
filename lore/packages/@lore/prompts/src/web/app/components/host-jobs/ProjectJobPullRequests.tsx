import {
  Badge,
  Button,
  cn,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  textLinkClassName,
  textLinkUnderlineClassName,
  useToast,
} from "@alepha/ui";
import type { HostJobController } from "@lore/core/api";
import type { HostJobResource, PullRequestState } from "@lore/core/schemas";
import { currentProjectAtom, jobHref, useRank } from "@lore/core/web";
import { useAction, useClient, useQuery, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import {
  CircleX,
  ExternalLink,
  GitBranch,
  GitMerge,
  LoaderCircle,
  Wrench,
} from "lucide-react";
import { useState } from "react";

import ProjectJobLandDialog from "./ProjectJobLandDialog.tsx";

export interface ProjectJobPullRequestsProps {
  job: HostJobResource;
  /**
   * The project's slug, for the link to a follow-up job landing a pull
   * request (#Q4696).
   */
  projectSlug?: string;
  /**
   * The pull request whose Land the PR dialog opens with the page: the
   * `?land=<number>` of Needs you's link (#Q4696).
   */
  land?: number;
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
 *
 * Land the PR (#Q4696): once the job ended, an open pull request offers a
 * follow-up job that gets it to merge (`ProjectJobLandDialog`), or links to
 * the one already at work. `land`, from the `?land=<number>` of Needs you's
 * "PR open, job finished" link, opens its dialog.
 */
const ProjectJobPullRequests = (props: ProjectJobPullRequestsProps) => {
  const { tr } = useI18n();
  const api = useClient<HostJobController>();
  const [project] = useStore(currentProjectAtom);
  const rank = useRank();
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
        return {
          items,
          landing: job.landing ?? [],
          fixing: job.fixing ?? [],
          defaultBranch: job.defaultBranch,
          workflowsBlocked: Boolean(job.workflowsBlocked),
        };
      },
      enabled: live,
      runEvery: live ? 30_000 : undefined,
      onError: () => {},
    },
    // `runEvery` is read on each render, so `live` stays out of the deps.
    [api, props.job.id],
  );
  const items = read.data?.items ?? props.job.pullRequests ?? [];
  const landing = read.data?.landing ?? props.job.landing ?? [];
  const fixing = read.data?.fixing ?? props.job.fixing ?? [];
  const defaultBranch = read.data?.defaultBranch ?? props.job.defaultBranch;
  const workflowsBlocked = read.data
    ? read.data.workflowsBlocked
    : Boolean(props.job.workflowsBlocked);
  const canUpdateQuest = project ? rank.can("quest:update") : true;
  // A job still queued or running lands its own pull request.
  const ended = props.job.status !== "queued" && props.job.status !== "running";
  const toaster = useToast();
  const [landingPr, setLandingPr] = useState<number | undefined>(
    ended ? props.land : undefined,
  );
  const land = useAction<[number, string], { outcome: string; jobId?: string }>(
    {
      handler: async (_ctx, number, note) => {
        const started = await api.landJobPullRequest({
          params: { jobId: props.job.id, number },
          body: note ? { note } : {},
        });
        await read.refetch();
        return started;
      },
      // The refusal is said in the dialog, which stays open.
      onError: () => {},
    },
    [api, props.job.id],
  );
  const fix = useAction<[number], { jobId: string }>(
    {
      handler: async (_ctx, number) => {
        const started = await api.fixProjectPullRequest({
          params: { projectId: props.job.projectId, number },
        });
        toaster.success(tr("jobs.fix.started"));
        await read.refetch();
        return started;
      },
    },
    [api, props.job.projectId, toaster, tr],
  );
  if (items.length === 0) return null;
  // Never over a pull request a job is already at work on: a reload of
  // Needs you's `?land=` then shows the row's link, not the dialog.
  const toLand = items.find(
    (pr) =>
      pr.number === landingPr &&
      pr.state === "open" &&
      !landing.some((it) => it.number === pr.number) &&
      !fixing.some((it) => it.number === pr.number),
  );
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
            className="flex min-w-0 items-center gap-1 font-medium"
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
            {pr.state === "open" && pr.skipped && (
              <Badge variant="tint" tone="warning">
                {tr("pullRequest.skipped")}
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
          {/* Land the PR (#Q4696) and Fix PR (#Q5545), once the job ended:
              the active follow-up or fix-pr job linked, or the actions that
              start them. */}
          {ended &&
            pr.state === "open" &&
            (() => {
              const activeFix = fixing.find((it) => it.number === pr.number);
              if (activeFix) {
                return (
                  <span
                    className="text-muted-foreground flex items-center gap-1 text-xs"
                    data-testid="job-pull-request-fixing"
                  >
                    <LoaderCircle className="size-3 shrink-0 animate-spin" />
                    {props.projectSlug ? (
                      <Link
                        href={jobHref(props.projectSlug, {
                          id: activeFix.jobId,
                          sessionRoomId: activeFix.sessionRoomId,
                        })}
                        className={textLinkClassName}
                      >
                        {tr("jobs.fix.busy")}
                      </Link>
                    ) : (
                      tr("jobs.fix.busy")
                    )}
                  </span>
                );
              }
              const activeLanding = landing.find(
                (it) => it.number === pr.number,
              );
              if (activeLanding) {
                const via = activeLanding.landingPullRequest;
                return (
                  <span
                    className="text-muted-foreground flex items-center gap-1 text-xs"
                    data-testid="job-pull-request-landing"
                  >
                    <LoaderCircle className="size-3 shrink-0 animate-spin" />
                    {props.projectSlug ? (
                      <Link
                        href={jobHref(props.projectSlug, {
                          id: activeLanding.jobId,
                          sessionRoomId: activeLanding.sessionRoomId,
                        })}
                        className={textLinkClassName}
                      >
                        {tr("jobs.land.busy")}
                      </Link>
                    ) : (
                      tr("jobs.land.busy")
                    )}
                    {/* The batch's landing pull request, once opened (#Q5103). */}
                    {via ? (
                      <a
                        href={via.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={textLinkClassName}
                        data-testid="job-pull-request-landing-pr"
                      >
                        {tr("jobs.land.via", { args: [String(via.number)] })}
                      </a>
                    ) : null}
                  </span>
                );
              }
              const needsFix =
                canUpdateQuest &&
                pr.headRef !== "lore/land" &&
                (!defaultBranch || pr.baseRef === defaultBranch) &&
                (pr.mergeableState === "dirty" ||
                  pr.checks === "failing" ||
                  Boolean(pr.skipped));
              const fixDisabledMessage =
                pr.workflows && workflowsBlocked
                  ? tr("statusBar.prs.fixDisabled.workflows")
                  : pr.headRef.includes(":")
                    ? tr("statusBar.prs.fixDisabled.fork")
                    : undefined;
              return (
                <span className="flex flex-wrap items-center gap-1.5">
                  <Button
                    variant="outlined"
                    size="sm"
                    onClick={() => setLandingPr(pr.number)}
                    data-testid="job-pull-request-land"
                  >
                    <GitMerge className="size-3.5" />
                    {tr("jobs.land")}
                  </Button>
                  {needsFix &&
                    (fixDisabledMessage ? (
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <span className="inline-flex">
                              <Button
                                variant="outlined"
                                size="sm"
                                disabled
                                aria-label={fixDisabledMessage}
                                data-testid="job-pull-request-fix"
                              >
                                <Wrench className="size-3.5" />
                                {tr("jobs.fix")}
                              </Button>
                            </span>
                          }
                        />
                        <TooltipContent>{fixDisabledMessage}</TooltipContent>
                      </Tooltip>
                    ) : (
                      <Button
                        variant="outlined"
                        size="sm"
                        loading={fix.loading}
                        disabled={fix.loading}
                        onClick={() => void fix.run(pr.number)}
                        data-testid="job-pull-request-fix"
                      >
                        <Wrench className="size-3.5" />
                        {tr("jobs.fix")}
                      </Button>
                    ))}
                </span>
              );
            })()}
        </span>
      ))}
      {shared && (
        <span className="text-muted-foreground text-xs">
          {tr("pullRequest.sharedByQuest")}
        </span>
      )}
      <ProjectJobLandDialog
        pullRequest={toLand}
        onClose={() => setLandingPr(undefined)}
        landing={land.loading}
        onLand={async (note) => {
          const result = await land.run(toLand!.number, note);
          if (result.ok) {
            toaster.success(tr("jobs.land.started"));
            return undefined;
          }
          // Dropped or aborted: the run already under way answers.
          return result.reason === "error" ? result.error.message : undefined;
        }}
      />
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
