import {
  Button,
  Popover,
  PopoverContent,
  PopoverTrigger,
  useToast,
} from "@alepha/ui";
import { useAction, useClient, useQueryClient, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import { GitBranch, GitMerge, LoaderCircle } from "lucide-react";
import { useState } from "react";

import type { HostJobController } from "../../../../../api/controllers/HostJobController.ts";
import { jobHref } from "../../../../../api/schemas/jobHref.ts";
import type { ProjectStatusBar } from "../../../../../api/schemas/projectStatusBarSchema.ts";
import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";
import ProjectStatusBarButton from "./ProjectStatusBarButton.tsx";

export interface StatusBarLandingProps {
  data?: ProjectStatusBar["landing"];
}

/**
 * Quest Flow landing segment of the desktop project status bar (#Q5777):
 * the branches waiting to land (`e/<n>`, `q/<id>`, a run's `b/<job>`,
 * #Q5815), each linked to its epic or quest, or to each of its quests, the landing job while one runs, and **Land now**, which starts
 * `land` without waiting.
 */
const StatusBarLanding = (props: StatusBarLandingProps) => {
  const { tr } = useI18n();
  const toaster = useToast();
  const jobApi = useClient<HostJobController>();
  const queryClient = useQueryClient();
  const [project] = useStore(currentProjectAtom);
  const [open, setOpen] = useState(false);

  const projectId = project?.id;
  const projectSlug = project?.slug;
  const data = props.data;

  const landNow = useAction<[], void>(
    {
      handler: async () => {
        if (projectId === undefined) return;
        await jobApi.landNow({ params: { projectId } });
        toaster.success(tr("statusBar.landing.started"));
        queryClient.invalidate(["project-status-bar", projectId]);
        queryClient.invalidate(["host-jobs-header", projectId]);
      },
    },
    [jobApi, projectId, queryClient, toaster, tr],
  );

  if (!data) return null;

  const count = data.branches.length;
  const label = data.job
    ? tr("statusBar.landing.running")
    : count === 1
      ? tr("statusBar.landing.countOne")
      : tr("statusBar.landing.countMany", { args: [String(count)] });

  const jobStatus = data.job
    ? data.job.status === "running"
      ? tr("statusBar.landing.running")
      : tr("statusBar.landing.queued")
    : undefined;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <ProjectStatusBarButton
            open={open}
            tone={data.job ? "warning" : "default"}
            data-testid="status-bar-landing"
            aria-label={label}
          />
        }
      >
        {data.job ? (
          <LoaderCircle className="size-3 shrink-0 motion-safe:animate-spin" />
        ) : (
          <GitMerge className="text-primary size-3 shrink-0" />
        )}
        <span>{label}</span>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        sideOffset={8}
        arrow
        className="w-[24rem] max-w-[calc(100vw-2rem)] p-0"
        data-testid="status-bar-landing-popover"
      >
        <div className="flex items-center justify-between gap-2 border-b px-3 py-2">
          <span className="text-xs font-semibold">
            {tr("statusBar.landing.title")}
          </span>
          {data.job && jobStatus ? (
            projectSlug ? (
              <Link
                href={jobHref(projectSlug, {
                  id: data.job.id,
                  ...(data.job.sessionRoomId
                    ? { sessionRoomId: data.job.sessionRoomId }
                    : {}),
                })}
                onClick={() => setOpen(false)}
                className="text-warning-text inline-flex shrink-0 items-center gap-1 text-[11px] font-medium hover:underline"
                data-testid="status-bar-landing-job"
              >
                <LoaderCircle className="size-3 motion-safe:animate-spin" />
                {jobStatus}
              </Link>
            ) : (
              <span
                className="text-warning-text inline-flex shrink-0 items-center gap-1 text-[11px] font-medium"
                data-testid="status-bar-landing-job"
              >
                <LoaderCircle className="size-3 motion-safe:animate-spin" />
                {jobStatus}
              </span>
            )
          ) : (
            data.canLand && (
              <Button
                type="button"
                size="xs"
                variant="outlined"
                loading={landNow.loading}
                onClick={() => void landNow.run()}
                data-testid="status-bar-landing-now"
              >
                <GitMerge className="size-3" />
                {tr("statusBar.landing.landNow")}
              </Button>
            )
          )}
        </div>
        {count > 0 && (
          <ul className="divide-border/50 max-h-80 divide-y overflow-y-auto">
            {data.branches.map((it) => {
              // One link per source: its epic, or its quest when it holds
              // one; a run's branch holding several quests links each.
              const single = it.epic
                ? {
                    href: `epics/${it.epic.number}`,
                    title: it.epic.title,
                  }
                : it.quests.length === 1
                  ? {
                      href: `quests/${it.quests[0].shortId}`,
                      title: it.quests[0].title,
                    }
                  : undefined;
              const branchLabel = (
                <span className="text-muted-foreground inline-flex shrink-0 items-center gap-1 font-mono text-[11px]">
                  <GitBranch className="size-2.5 shrink-0" />
                  {it.branch}
                </span>
              );
              if (!single) {
                return (
                  <li
                    key={it.branch}
                    data-testid={`status-bar-landing-${it.branch}`}
                    className="flex flex-col gap-1 px-3 py-2 text-xs font-medium"
                  >
                    {branchLabel}
                    <ul className="flex flex-col gap-0.5 pl-3.5">
                      {it.quests.map((quest) => (
                        <li key={quest.shortId} className="min-w-0 truncate">
                          {projectSlug ? (
                            <Link
                              href={`/${projectSlug}/quests/${quest.shortId}`}
                              onClick={() => setOpen(false)}
                              title={quest.title}
                              className="hover:text-primary transition-colors"
                            >
                              {quest.title}
                            </Link>
                          ) : (
                            quest.title
                          )}
                        </li>
                      ))}
                    </ul>
                  </li>
                );
              }
              const href = projectSlug
                ? `/${projectSlug}/${single.href}`
                : undefined;
              const body = (
                <>
                  {branchLabel}
                  <span className="min-w-0 truncate">{single.title}</span>
                </>
              );
              return (
                <li
                  key={it.branch}
                  data-testid={`status-bar-landing-${it.branch}`}
                >
                  {href ? (
                    <Link
                      href={href}
                      onClick={() => setOpen(false)}
                      title={single.title}
                      className="hover:bg-hover-weak hover:text-primary flex min-w-0 items-center gap-2 px-3 py-2 text-xs font-medium transition-colors"
                    >
                      {body}
                    </Link>
                  ) : (
                    <div className="flex min-w-0 items-center gap-2 px-3 py-2 text-xs font-medium">
                      {body}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </PopoverContent>
    </Popover>
  );
};

export default StatusBarLanding;
