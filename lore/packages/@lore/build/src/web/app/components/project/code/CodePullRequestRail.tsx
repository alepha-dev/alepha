import { Badge, Button } from "@alepha/ui";
import type { HostJobController, PullRequestController } from "@lore/core/api";
import {
  canInProject,
  currentProjectAtom,
  hasCapability,
  jobHref,
  ResourceRailRegistry,
  type ResourceRailSubject,
} from "@lore/core/web";
import {
  useAction,
  useClient,
  useInject,
  useQuery,
  useStore,
} from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link, useRouter } from "alepha/react/router";
import {
  Bot,
  CheckCircle2,
  Clock,
  ExternalLink,
  GitBranch,
  Link2,
  Rocket,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import { useState } from "react";

import type { CodePullRequestDetail } from "../../../../../api/schemas/codePullRequestDetailSchema.ts";
import { currentCodeRepoAtom } from "../../../atoms/currentCodeRepoAtom.ts";
import CodePullRequestRailSlot from "./CodePullRequestRailSlot.tsx";

export interface CodePullRequestRailProps {
  pr: CodePullRequestDetail;
  onUpdated: () => void;
}

/**
 * Agent-native right sidebar rail for a Lore pull request (#Q5445):
 * metadata, linked quests & epics (via `PullRequestController`), matching
 * agent jobs + token/cost summary (via `HostJobController`), registered rail
 * slots (`ResourceRailRegistry.rows("pull-request")`, e.g. covered
 * requirements/use cases), commit check statuses, and **Land this PR**.
 */
const CodePullRequestRail = (props: CodePullRequestRailProps) => {
  const { tr } = useI18n();
  // cross-package route: `projectJob` belongs to `@lore/prompts`
  const router = useRouter<any>();
  const [project] = useStore(currentProjectAtom);
  const [repoDetail] = useStore(currentCodeRepoAtom);
  const corePrApi = useClient<PullRequestController>();
  const jobApi = useClient<HostJobController>();
  const slots = useInject(ResourceRailRegistry).rows("pull-request");

  const projectId = project?.id;
  const canReadMachines = canInProject(project, "machine:read");
  const promptsEnabled = Boolean(project && hasCapability(project, "prompts"));

  const carriersQuery = useQuery(
    {
      enabled: projectId !== undefined,
      key: ["code-pull-request-carriers", projectId, props.pr.url],
      handler: () =>
        corePrApi.getPullRequestCarriers({
          params: { projectId: projectId! },
          body: { urls: [props.pr.url] },
        }),
      onError: () => {},
    },
    [projectId, props.pr.url],
  );

  const jobsQuery = useQuery(
    {
      enabled: projectId !== undefined && canReadMachines,
      key: [
        "code-pull-request-jobs",
        projectId,
        props.pr.number,
        props.pr.headRef,
      ],
      handler: () =>
        jobApi.listPullRequestJobs({
          params: { projectId: projectId!, number: props.pr.number },
          query: { headRef: props.pr.headRef },
        }),
      onError: () => {},
    },
    [projectId, props.pr.number, props.pr.headRef, canReadMachines],
  );

  const landingQuery = useQuery(
    {
      enabled:
        projectId !== undefined &&
        promptsEnabled &&
        canReadMachines &&
        props.pr.state === "open",
      key: ["project-landing", projectId],
      handler: () => jobApi.getLanding({ params: { projectId: projectId! } }),
      onError: () => {},
    },
    [projectId, promptsEnabled, canReadMachines, props.pr.state],
  );

  const [landed, setLanded] = useState(false);

  const land = useAction<[], void>(
    {
      handler: async () => {
        if (!project) return;
        await jobApi.landProjectPullRequest({
          params: { projectId: project.id, number: props.pr.number },
          body: {},
        });
        setLanded(true);
        await landingQuery.refetch();
        props.onUpdated();
      },
    },
    [jobApi, project?.id, props.pr.number, landingQuery, props.onUpdated],
  );

  if (!project || !repoDetail) return null;

  const carrier = carriersQuery.data?.items[0];
  const quests = carrier?.quests ?? [];
  const epics = carrier?.epics ?? [];
  const jobs = jobsQuery.data?.items ?? [];

  const subject: ResourceRailSubject = {
    projectId: project.id,
    number: props.pr.number,
    repoSlug: repoDetail.repository.slug,
    url: props.pr.url,
    headRef: props.pr.headRef,
    repositoryId: props.pr.repositoryId,
    epicNumbers: epics.map((epic) => epic.number),
  };

  const batchBusy = landingQuery.data?.open === true && !landingQuery.data.held;

  const showLandButton =
    promptsEnabled &&
    canReadMachines &&
    project.jobMergePolicy !== "review" &&
    props.pr.state === "open" &&
    props.pr.review !== "changes_requested" &&
    props.pr.baseRef === repoDetail.repository.defaultBranch &&
    !batchBusy;

  const mergeableLabel =
    props.pr.mergeableState === "clean"
      ? tr("code.pr.rail.mergeable.clean")
      : props.pr.mergeableState === "behind"
        ? tr("code.pr.rail.mergeable.behind")
        : props.pr.mergeableState === "dirty"
          ? tr("code.pr.rail.mergeable.dirty")
          : undefined;

  return (
    <aside
      className="bg-card flex flex-col gap-3 rounded-md border p-4 text-sm"
      data-testid="pr-rail"
    >
      <div className="flex flex-col gap-2 text-xs">
        {(props.pr.author?.name || props.pr.author?.username) && (
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground">
              {tr("code.pr.rail.author")}
            </span>
            <span className="font-medium">
              {props.pr.author.name || props.pr.author.username}
            </span>
          </div>
        )}
        <div className="flex items-center justify-between gap-2">
          <span className="text-muted-foreground flex items-center gap-1">
            <GitBranch className="size-3.5" aria-hidden />
            {tr("code.pr.rail.branches")}
          </span>
          <span className="truncate font-mono">
            {props.pr.headRef} → {props.pr.baseRef}
          </span>
        </div>
        {mergeableLabel && (
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground">
              {tr("code.pr.rail.mergeable")}
            </span>
            <Badge
              variant="tint"
              tone={
                props.pr.mergeableState === "clean"
                  ? "success"
                  : props.pr.mergeableState === "dirty"
                    ? "danger"
                    : "warning"
              }
            >
              {mergeableLabel}
            </Badge>
          </div>
        )}
        {(props.pr.mergedByAuthor?.name ||
          props.pr.mergedByAuthor?.username) && (
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground">
              {tr("code.pr.rail.mergedBy")}
            </span>
            <span className="font-medium">
              {props.pr.mergedByAuthor.name || props.pr.mergedByAuthor.username}
            </span>
          </div>
        )}
      </div>

      {(quests.length > 0 || epics.length > 0) && (
        <div
          className="flex flex-col gap-1.5 border-t pt-3"
          data-testid="pr-rail-linked"
        >
          <div className="text-muted-foreground flex items-center gap-1.5 text-xs font-medium">
            <Link2 className="size-3.5" aria-hidden />
            <span>{tr("code.pr.rail.linked")}</span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {quests.map((quest) => (
              <Link
                key={`q-${quest.number}`}
                href={`/${project.slug}/quests/${quest.number}`}
                title={quest.title}
              >
                <Badge variant="outline" className="font-mono text-xs">
                  #Q{quest.number}
                </Badge>
              </Link>
            ))}
            {epics.map((epic) => (
              <Link
                key={`e-${epic.number}`}
                href={`/${project.slug}/epics/${epic.number}`}
                title={epic.title}
              >
                <Badge variant="outline" className="font-mono text-xs">
                  #E{epic.number}
                </Badge>
              </Link>
            ))}
          </div>
        </div>
      )}

      {jobs.length > 0 && (
        <div
          className="flex flex-col gap-1.5 border-t pt-3"
          data-testid="pr-rail-jobs"
        >
          <div className="text-muted-foreground flex items-center gap-1.5 text-xs font-medium">
            <Bot className="size-3.5" aria-hidden />
            <span>{tr("code.pr.rail.jobs")}</span>
          </div>
          <ul className="flex flex-col gap-2 text-xs">
            {jobs.map((job) => {
              const href = job.sessionRoomId
                ? jobHref(project.slug, job)
                : (router.path("projectJob", {
                    params: { projectSlug: project.slug, jobId: job.id },
                  }) as `/${string}`);
              return (
                <li
                  key={job.id}
                  className="chrome flex flex-col gap-1 rounded border p-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <Link
                      href={href}
                      className="truncate font-medium hover:underline"
                    >
                      {job.prompt ?? job.id.slice(0, 8)}
                    </Link>
                    <Badge variant="outline">{job.status}</Badge>
                  </div>
                  <div className="text-muted-foreground flex flex-wrap items-center gap-2">
                    {job.turns != null && (
                      <span>
                        {tr("code.pr.rail.jobsTurns", {
                          args: [String(job.turns)],
                        })}
                      </span>
                    )}
                    {(job.inputTokens != null || job.outputTokens != null) && (
                      <span>
                        {tr("code.pr.rail.jobsTokens", {
                          args: [
                            String(job.inputTokens ?? 0),
                            String(job.outputTokens ?? 0),
                          ],
                        })}
                      </span>
                    )}
                    {job.costUsd != null && (
                      <span>${job.costUsd.toFixed(4)}</span>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {slots.map((entry) => (
        <CodePullRequestRailSlot
          key={entry.key}
          entry={entry}
          subject={subject}
        />
      ))}

      {props.pr.statuses.length > 0 && (
        <div
          className="flex flex-col gap-1.5 border-t pt-3"
          data-testid="pr-rail-statuses"
        >
          <div className="text-muted-foreground flex items-center gap-1.5 text-xs font-medium">
            <ShieldCheck className="size-3.5" aria-hidden />
            <span>{tr("code.pr.rail.checks")}</span>
          </div>
          <ul className="flex flex-col gap-1.5 text-xs">
            {props.pr.statuses.map((st) => (
              <li
                key={st.id}
                className="flex items-start justify-between gap-2"
              >
                <div className="flex min-w-0 items-start gap-1.5">
                  {st.state === "passing" ? (
                    <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-green-600 dark:text-green-400" />
                  ) : st.state === "failing" ? (
                    <XCircle className="mt-0.5 size-3.5 shrink-0 text-red-600 dark:text-red-400" />
                  ) : (
                    <Clock className="mt-0.5 size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                  )}
                  <div className="flex min-w-0 flex-col">
                    <span className="truncate font-mono">{st.context}</span>
                    {st.description && (
                      <span className="text-muted-foreground truncate">
                        {st.description}
                      </span>
                    )}
                  </div>
                </div>
                {st.targetUrl &&
                st.targetUrl.startsWith("/") &&
                !st.targetUrl.startsWith("//") ? (
                  <Link
                    href={st.targetUrl}
                    className="text-muted-foreground hover:text-foreground shrink-0"
                  >
                    <ExternalLink className="size-3.5" />
                  </Link>
                ) : (
                  st.targetUrl &&
                  /^https?:\/\//i.test(st.targetUrl) && (
                    <a
                      href={st.targetUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-muted-foreground hover:text-foreground shrink-0"
                    >
                      <ExternalLink className="size-3.5" />
                    </a>
                  )
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {showLandButton && (
        <div className="border-t pt-3">
          <Button
            type="button"
            variant="outlined"
            className="w-full"
            loading={land.loading}
            data-testid="pr-rail-land"
            onClick={() => void land.run()}
          >
            <Rocket className="size-4" />
            {landed && !land.loading
              ? tr("code.pr.rail.landed")
              : tr("code.pr.rail.land")}
          </Button>
        </div>
      )}
    </aside>
  );
};

export default CodePullRequestRail;
