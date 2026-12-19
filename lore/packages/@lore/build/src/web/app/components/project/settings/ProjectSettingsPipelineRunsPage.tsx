import {
  Badge,
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Input,
  TimeAgo,
} from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import { currentProjectAtom } from "@lore/core/web";
import { z } from "alepha";
import { useClient, useQuery, useStore } from "alepha/react";
import { useForm, useFormValues } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import { Clock, FolderGit2, GitBranch, History } from "lucide-react";
import { useState } from "react";

import type { CiPipelineController } from "../../../../../api/controllers/CiPipelineController.ts";
import type { CiRunController } from "../../../../../api/controllers/CiRunController.ts";
import type { GitRepositoryController } from "../../../../../api/controllers/GitRepositoryController.ts";
import type {
  CiRunEvent,
  CiRunStatus,
} from "../../../../../api/schemas/ciRunValues.ts";
import type { GitRepository } from "../../../../../api/schemas/gitRepositorySchema.ts";
import { formatCiDuration } from "../code/ci/ciLogParser.ts";
import { CiStatusBadge } from "../code/ci/CiStatusBadge.tsx";
import { CiRepositorySelect } from "./CiRepositorySelect.tsx";

const ciRunsFilterSchema = z.object({
  pipeline: z.string().optional(),
  event: z.string().optional(),
  status: z.string().optional(),
});

export interface ProjectSettingsPipelineRunsPageProps {
  projectId?: number;
  repositories?: GitRepository[];
}

/**
 * Settings > Pipelines > Runs (`/<project>/settings/pipelines/runs`, #E231,
 * #Q5634): filtered CI runs list with links to live step logs.
 */
const ProjectSettingsPipelineRunsPage = (
  props: ProjectSettingsPipelineRunsPageProps,
) => {
  const { tr } = useI18n();
  const repoApi = useClient<GitRepositoryController>();
  const pipelineApi = useClient<CiPipelineController>();
  const runApi = useClient<CiRunController>();
  const [project] = useStore(currentProjectAtom);

  const projectId = props.projectId ?? project?.id;
  const projectSlug = project?.slug ?? "";

  const reposQuery = useQuery(
    {
      key: ["ci-settings-repos", projectId],
      enabled: Boolean(projectId) && props.repositories === undefined,
      handler: () =>
        repoApi.listGitRepositories({
          params: { projectId: projectId! },
        }),
    },
    [projectId],
  );

  const repositories =
    props.repositories ?? reposQuery.data?.repositories ?? [];
  const [selectedRepoSlug, setSelectedRepoSlug] = useState<string>("");
  const activeRepo =
    repositories.find((r) => r.slug === selectedRepoSlug) ?? repositories[0];
  const repoSlug = activeRepo?.slug ?? "";

  const filterForm = useForm({
    schema: ciRunsFilterSchema,
    initialValues: {},
    handler: () => {},
  });
  const filterValues = useFormValues(filterForm);
  const pipelineFilter = filterValues.pipeline ?? "";
  const [refFilter, setRefFilter] = useState("");
  const eventFilter = (filterValues.event ?? "") as CiRunEvent | "";
  const statusFilter = (filterValues.status ?? "") as CiRunStatus | "";

  const pipelinesQuery = useQuery(
    {
      key: ["ci-pipelines", projectId, repoSlug],
      enabled: Boolean(projectId && repoSlug),
      handler: () =>
        pipelineApi.listCiPipelines({
          params: { projectId: projectId!, slug: repoSlug },
        }),
    },
    [projectId, repoSlug],
  );

  const runsQuery = useQuery(
    {
      key: [
        "ci-runs",
        projectId,
        repoSlug,
        pipelineFilter,
        refFilter,
        eventFilter,
        statusFilter,
      ],
      enabled: Boolean(projectId && repoSlug),
      handler: () =>
        runApi.listCiRuns({
          params: { projectId: projectId!, slug: repoSlug },
          query: {
            ...(pipelineFilter ? { pipeline: pipelineFilter } : {}),
            ...(refFilter.trim() ? { ref: refFilter.trim() } : {}),
            ...(eventFilter ? { event: eventFilter } : {}),
            ...(statusFilter ? { status: statusFilter } : {}),
          },
        }),
    },
    [projectId, repoSlug, pipelineFilter, refFilter, eventFilter, statusFilter],
  );

  if (!projectId) return null;

  if (!repoSlug) {
    return (
      <div
        className="bg-card rounded-md border"
        data-testid="settings-pipeline-runs"
      >
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <FolderGit2 />
            </EmptyMedia>
            <EmptyTitle>{tr("code.repos.empty.title")}</EmptyTitle>
          </EmptyHeader>
        </Empty>
      </div>
    );
  }

  const pipelines = pipelinesQuery.data?.pipelines ?? [];
  const runs = runsQuery.data?.runs ?? [];

  return (
    <div className="flex flex-col gap-4" data-testid="settings-pipeline-runs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <History className="text-muted-foreground size-4" />
          <h2 className="text-base font-semibold">
            {tr("code.ci.runs.title")}
          </h2>
          <CiRepositorySelect
            repositories={repositories}
            value={repoSlug}
            onChange={setSelectedRepoSlug}
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Control
            input={filterForm.input.pipeline}
            label=""
            inputProps={{ "aria-label": tr("code.ci.runs.filterPipeline") }}
            placeholder={tr("code.ci.runs.allPipelines")}
            clearable
            size="sm"
            triggerClassName="w-auto min-w-36"
            items={pipelines.map((p) => ({
              value: p.slug,
              label: p.name,
            }))}
          />
          <Input
            className="h-8 w-40 text-xs"
            value={refFilter}
            onChange={(e) => setRefFilter(e.target.value)}
            placeholder={tr("code.ci.runs.filterRef")}
          />
          <Control
            input={filterForm.input.event}
            label=""
            inputProps={{ "aria-label": tr("code.ci.runs.filterEvent") }}
            placeholder={tr("code.ci.runs.allEvents")}
            clearable
            size="sm"
            triggerClassName="w-auto min-w-32"
            items={[
              {
                value: "pull_request",
                label: tr("code.ci.trigger.pullRequest"),
              },
              { value: "push", label: tr("code.ci.trigger.push") },
              { value: "tag", label: tr("code.ci.trigger.tag") },
              { value: "dispatch", label: tr("code.ci.trigger.dispatch") },
              { value: "child", label: tr("code.ci.trigger.child") },
            ]}
          />
          <Control
            input={filterForm.input.status}
            label=""
            inputProps={{ "aria-label": tr("code.ci.runs.filterStatus") }}
            placeholder={tr("code.ci.runs.allStatuses")}
            clearable
            size="sm"
            triggerClassName="w-auto min-w-32"
            items={[
              { value: "queued", label: tr("code.ci.status.queued") },
              { value: "running", label: tr("code.ci.status.running") },
              { value: "succeeded", label: tr("code.ci.status.succeeded") },
              { value: "failed", label: tr("code.ci.status.failed") },
              { value: "cancelled", label: tr("code.ci.status.cancelled") },
            ]}
          />
        </div>
      </div>

      {runs.length === 0 ? (
        <div className="bg-card rounded-md border">
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <History />
              </EmptyMedia>
              <EmptyTitle>{tr("code.ci.runs.empty")}</EmptyTitle>
            </EmptyHeader>
          </Empty>
        </div>
      ) : (
        <div className="bg-card divide-border divide-y rounded-md border">
          {runs.map((run) => {
            const durationMs =
              run.startedAt && run.endedAt
                ? Date.parse(run.endedAt) - Date.parse(run.startedAt)
                : null;
            const runHref = `/${projectSlug}/settings/pipelines/runs/${repoSlug}/${run.id}`;

            return (
              <div
                key={run.id}
                className="hover:bg-hover-weak flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm"
              >
                <div className="flex min-w-0 flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <CiStatusBadge status={run.status} />
                    <Link
                      href={runHref}
                      className="font-medium hover:underline"
                    >
                      #{run.runNumber} {run.pipelineName}
                    </Link>
                    <Badge variant="secondary">{run.event}</Badge>
                    {run.parentJobId && (
                      <Badge variant="outline">
                        {tr("code.ci.runs.childOf", {
                          args: [run.parentJobId.slice(0, 8)],
                        })}
                      </Badge>
                    )}
                  </div>
                  <div className="text-muted-foreground flex flex-wrap items-center gap-3 text-xs">
                    <span className="inline-flex items-center gap-1 font-mono">
                      <GitBranch className="size-3" />
                      {run.ref}
                    </span>
                    <span className="font-mono">{run.sha.slice(0, 7)}</span>
                    {run.pullRequestNumber && (
                      <Link
                        href={`/${projectSlug}/code/${repoSlug}/pulls/${run.pullRequestNumber}`}
                        className="hover:underline"
                      >
                        PR #{run.pullRequestNumber}
                      </Link>
                    )}
                  </div>
                  {run.status === "queued" && run.queueReason && (
                    <div
                      data-testid="ci-run-queue-reason"
                      className="text-warning-text inline-flex items-center gap-1.5 text-xs"
                    >
                      <Clock className="size-3 shrink-0" />
                      <span>{run.queueReason}</span>
                    </div>
                  )}
                </div>

                <div className="text-muted-foreground flex items-center gap-4 text-xs">
                  <span>{formatCiDuration(durationMs)}</span>
                  <TimeAgo value={run.createdAt} />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default ProjectSettingsPipelineRunsPage;
