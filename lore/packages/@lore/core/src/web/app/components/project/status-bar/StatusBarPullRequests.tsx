import {
  Badge,
  Button,
  cn,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  useToast,
} from "@alepha/ui";
import { useAction, useClient, useQueryClient, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import {
  ArrowUpRight,
  CheckCircle2,
  CircleX,
  FileEdit,
  GitBranch,
  GitMerge,
  GitPullRequest,
  LoaderCircle,
  Wrench,
} from "lucide-react";
import { useState } from "react";

import type { HostJobController } from "../../../../../api/controllers/HostJobController.ts";
import { jobHref } from "../../../../../api/schemas/jobHref.ts";
import type { ProjectStatusBar } from "../../../../../api/schemas/projectStatusBarSchema.ts";
import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";
import ProjectStatusBarButton from "./ProjectStatusBarButton.tsx";

export interface StatusBarPullRequestsProps {
  data?: ProjectStatusBar["pullRequests"];
}

/**
 * Connected repository pull requests segment for the desktop project status bar
 * (#Q5518): shows the open PR count and opens a list popover with check/review
 * state and direct **Land** / **Land now** actions when Prompts and the
 * `land-pull-requests` workflow are enabled.
 */
const StatusBarPullRequests = (props: StatusBarPullRequestsProps) => {
  const { tr } = useI18n();
  const toaster = useToast();
  const jobApi = useClient<HostJobController>();
  const queryClient = useQueryClient();
  const [project] = useStore(currentProjectAtom);
  const [open, setOpen] = useState(false);

  const projectId = project?.id;
  const projectSlug = project?.slug;
  const data = props.data;

  const landOne = useAction<[number: number], void>(
    {
      handler: async (_ctx, number) => {
        if (projectId === undefined) return;
        await jobApi.landProjectPullRequest({
          params: { projectId, number },
          body: {},
        });
        toaster.success(
          tr("statusBar.prs.landStarted", { args: [String(number)] }),
        );
        queryClient.invalidate(["project-status-bar", projectId]);
        queryClient.invalidate(["host-jobs-header", projectId]);
      },
    },
    [jobApi, projectId, queryClient, toaster, tr],
  );

  const fixOne = useAction<[number: number], void>(
    {
      handler: async (_ctx, number) => {
        if (projectId === undefined) return;
        await jobApi.fixProjectPullRequest({
          params: { projectId, number },
        });
        toaster.success(
          tr("statusBar.prs.fixStarted", { args: [String(number)] }),
        );
        queryClient.invalidate(["project-status-bar", projectId]);
        queryClient.invalidate(["host-jobs-header", projectId]);
      },
    },
    [jobApi, projectId, queryClient, toaster, tr],
  );

  const landAll = useAction<[], void>(
    {
      handler: async () => {
        if (projectId === undefined) return;
        await jobApi.landNow({ params: { projectId } });
        toaster.success(tr("statusBar.prs.landNowStarted"));
        queryClient.invalidate(["project-status-bar", projectId]);
        queryClient.invalidate(["host-jobs-header", projectId]);
      },
    },
    [jobApi, projectId, queryClient, toaster, tr],
  );

  if (!data || data.total === 0) {
    return null;
  }

  const busy = landOne.loading || landAll.loading || fixOne.loading;
  const tone =
    data.failingCount > 0 ? "danger" : data.landingBusy ? "warning" : "default";

  const isLore = data.source === "lore";
  const pullsHref = data.repositoryUrl
    ? data.source === "gitlab"
      ? `${data.repositoryUrl}/-/merge_requests`
      : `${data.repositoryUrl}/pulls`
    : undefined;

  const label =
    data.total === 1
      ? tr("statusBar.prs.countOne")
      : tr("statusBar.prs.countMany", { args: [String(data.total)] });

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <ProjectStatusBarButton
            open={open}
            tone={tone}
            data-testid="status-bar-prs"
            aria-label={label}
          />
        }
      >
        {data.landingBusy ? (
          <LoaderCircle className="size-3 shrink-0 motion-safe:animate-spin" />
        ) : (
          <GitPullRequest
            className={cn(
              "size-3 shrink-0",
              data.failingCount === 0 && "text-primary",
            )}
          />
        )}
        <span>{label}</span>
        {data.failingCount > 0 && (
          <span className="bg-danger/15 text-danger-text rounded px-1 py-0.5 text-[10px] leading-none font-semibold">
            {tr("statusBar.prs.failingShort", {
              args: [String(data.failingCount)],
            })}
          </span>
        )}
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        sideOffset={8}
        arrow
        className="w-[26rem] max-w-[calc(100vw-2rem)] p-0"
        data-testid="status-bar-prs-popover"
      >
        <div className="flex items-center justify-between gap-2 border-b px-3 py-2">
          <div className="flex min-w-0 items-center gap-2">
            <span className="text-xs font-semibold">
              {tr("statusBar.prs.title")}
            </span>
            <span className="text-muted-foreground truncate font-mono text-[11px]">
              {data.repository}
            </span>
          </div>
          {data.landingBusy ? (
            <span
              className="text-warning-text inline-flex shrink-0 items-center gap-1 text-[11px] font-medium"
              data-testid="status-bar-prs-landing-busy"
            >
              <LoaderCircle className="size-3 motion-safe:animate-spin" />
              {data.landingPrUrl && data.landingPrNumber ? (
                isLore ? (
                  <Link
                    href={
                      projectSlug
                        ? `/${projectSlug}/code/pulls/${data.landingPrNumber}`
                        : internalPathname(data.landingPrUrl)
                    }
                    onClick={() => setOpen(false)}
                    className="hover:underline"
                    data-testid="status-bar-prs-landing-link"
                  >
                    {tr("statusBar.prs.landingVia", {
                      args: [String(data.landingPrNumber)],
                    })}
                  </Link>
                ) : (
                  <a
                    href={data.landingPrUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => setOpen(false)}
                    className="hover:underline"
                    data-testid="status-bar-prs-landing-link"
                  >
                    {tr("statusBar.prs.landingVia", {
                      args: [String(data.landingPrNumber)],
                    })}
                  </a>
                )
              ) : (
                tr("statusBar.prs.landing")
              )}
            </span>
          ) : (
            data.canLand &&
            data.readyCount > 0 && (
              <Button
                type="button"
                size="xs"
                variant="outlined"
                disabled={busy}
                loading={landAll.loading}
                onClick={() => void landAll.run()}
                data-testid="status-bar-prs-land-now"
              >
                <GitMerge className="size-3" />
                {tr("statusBar.prs.landNow")}
              </Button>
            )
          )}
        </div>
        <ul className="divide-border/50 max-h-80 divide-y overflow-y-auto">
          {data.items.map((pr) => (
            <li
              key={pr.number}
              className="hover:bg-hover-weak flex items-start justify-between gap-2 px-3 py-2 transition-colors"
              data-testid={`status-bar-pr-${pr.number}`}
            >
              <div className="flex min-w-0 flex-1 items-start gap-2">
                <span className="mt-0.5 shrink-0">
                  {pr.state === "draft" ? (
                    <FileEdit className="text-muted-foreground size-3.5" />
                  ) : pr.checks === "failing" ? (
                    <CircleX className="text-danger-text size-3.5" />
                  ) : pr.checks === "pending" ? (
                    <LoaderCircle className="text-warning-text size-3.5 motion-safe:animate-spin" />
                  ) : (
                    <CheckCircle2 className="text-success-text size-3.5" />
                  )}
                </span>
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  {isLore ? (
                    <Link
                      href={
                        projectSlug
                          ? `/${projectSlug}/code/pulls/${pr.number}`
                          : internalPathname(pr.url)
                      }
                      onClick={() => setOpen(false)}
                      title={`#${pr.number} ${pr.title}`}
                      className="hover:text-primary flex min-w-0 items-center gap-1 text-xs font-medium"
                    >
                      <span className="text-muted-foreground shrink-0 font-mono">
                        #{pr.number}
                      </span>
                      <span className="min-w-0 truncate">{pr.title}</span>
                    </Link>
                  ) : (
                    <a
                      href={pr.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => setOpen(false)}
                      title={`#${pr.number} ${pr.title}`}
                      className="hover:text-primary flex min-w-0 items-center gap-1 text-xs font-medium"
                    >
                      <span className="text-muted-foreground shrink-0 font-mono">
                        #{pr.number}
                      </span>
                      <span className="min-w-0 truncate">{pr.title}</span>
                    </a>
                  )}
                  <div className="text-muted-foreground flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span className="inline-flex max-w-44 items-center gap-1 truncate font-mono">
                      <GitBranch className="size-2.5 shrink-0" />
                      <span className="truncate">{pr.headRef}</span>
                    </span>
                    {pr.authorLogin && <span>@{pr.authorLogin}</span>}
                    {pr.state === "draft" && (
                      <Badge
                        variant="tint"
                        tone="neutral"
                        className="h-4 px-1 text-[10px]"
                      >
                        {tr("pullRequest.state.draft")}
                      </Badge>
                    )}
                    {pr.mergeableState === "dirty" && (
                      <Badge
                        variant="tint"
                        tone="danger"
                        className="h-4 px-1 text-[10px]"
                      >
                        {tr("pullRequest.conflict")}
                      </Badge>
                    )}
                    {pr.mergeableState === "behind" && (
                      <Badge
                        variant="tint"
                        tone="warning"
                        className="h-4 px-1 text-[10px]"
                      >
                        {tr("pullRequest.behind")}
                      </Badge>
                    )}
                    {pr.skipped && (
                      <Badge
                        variant="tint"
                        tone="warning"
                        className="h-4 px-1 text-[10px]"
                      >
                        {tr("pullRequest.skipped")}
                      </Badge>
                    )}
                  </div>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {pr.fixJobId ? (
                  projectSlug ? (
                    <Link
                      href={jobHref(projectSlug, {
                        id: pr.fixJobId,
                        ...(pr.fixJobSessionRoomId
                          ? { sessionRoomId: pr.fixJobSessionRoomId }
                          : {}),
                      })}
                      onClick={() => setOpen(false)}
                      className="text-primary inline-flex items-center gap-1 px-1.5 py-0.5 text-[11px] font-medium hover:underline"
                      data-testid={`status-bar-pr-fixing-${pr.number}`}
                    >
                      <LoaderCircle className="size-3 motion-safe:animate-spin" />
                      {tr("statusBar.prs.fixing")}
                    </Link>
                  ) : (
                    <span
                      className="text-muted-foreground inline-flex items-center gap-1 px-1.5 py-0.5 text-[11px] font-medium"
                      data-testid={`status-bar-pr-fixing-${pr.number}`}
                    >
                      <LoaderCircle className="size-3 motion-safe:animate-spin" />
                      {tr("statusBar.prs.fixing")}
                    </span>
                  )
                ) : pr.fixDisabledReason ? (
                  (() => {
                    const reason =
                      pr.fixDisabledReason === "workflows"
                        ? tr("statusBar.prs.fixDisabled.workflows")
                        : tr("statusBar.prs.fixDisabled.fork");
                    return (
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <span className="inline-flex">
                              <Button
                                type="button"
                                size="xs"
                                variant="minimal"
                                disabled
                                aria-label={reason}
                                className="shrink-0"
                                data-testid={`status-bar-pr-fix-${pr.number}`}
                              >
                                <Wrench className="size-3" />
                                {tr("statusBar.prs.fix")}
                              </Button>
                            </span>
                          }
                        />
                        <TooltipContent>{reason}</TooltipContent>
                      </Tooltip>
                    );
                  })()
                ) : (
                  pr.canFix && (
                    <Button
                      type="button"
                      size="xs"
                      variant="minimal"
                      loading={fixOne.loading}
                      disabled={busy}
                      onClick={() => void fixOne.run(pr.number)}
                      className="shrink-0"
                      data-testid={`status-bar-pr-fix-${pr.number}`}
                    >
                      <Wrench className="size-3" />
                      {tr("statusBar.prs.fix")}
                    </Button>
                  )
                )}
                {pr.canLand && !data.landingBusy && !pr.fixJobId && (
                  <Button
                    type="button"
                    size="xs"
                    variant="minimal"
                    loading={landOne.loading}
                    disabled={busy}
                    onClick={() => void landOne.run(pr.number)}
                    className="shrink-0"
                    data-testid={`status-bar-pr-land-${pr.number}`}
                  >
                    <GitMerge className="size-3" />
                    {tr("statusBar.prs.land")}
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
        {pullsHref &&
          (isLore ? (
            <Link
              href={internalPathname(pullsHref)}
              onClick={() => setOpen(false)}
              className="text-muted-foreground hover:text-foreground flex items-center justify-center gap-1 border-t px-3 py-1.5 text-xs transition-colors"
              data-testid="status-bar-prs-all"
            >
              {tr("statusBar.prs.viewOnForge")}
              <ArrowUpRight className="size-3" />
            </Link>
          ) : (
            <a
              href={pullsHref}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => setOpen(false)}
              className="text-muted-foreground hover:text-foreground flex items-center justify-center gap-1 border-t px-3 py-1.5 text-xs transition-colors"
              data-testid="status-bar-prs-all"
            >
              {tr("statusBar.prs.viewOnForge")}
              <ArrowUpRight className="size-3" />
            </a>
          ))}
      </PopoverContent>
    </Popover>
  );
};

export default StatusBarPullRequests;

/**
 * Strip the origin from an absolute Lore URL so Alepha Router `<Link>` can
 * navigate in-app without opening a new tab (#Q5689).
 */
const internalPathname = (url: string): string => {
  if (/^https?:\/\//i.test(url)) {
    try {
      const parsed = new URL(url);
      return `${parsed.pathname}${parsed.search}${parsed.hash}`;
    } catch {
      return url;
    }
  }
  return url;
};
