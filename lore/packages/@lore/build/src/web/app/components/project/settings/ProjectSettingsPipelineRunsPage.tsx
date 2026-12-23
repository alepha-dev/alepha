import { Badge, cn, textLinkUnderlineClassName, TimeAgo } from "@alepha/ui";
import {
  DataTable,
  type DataTableFilterFields,
  type DataTableFilterValues,
  type DataTablePreset,
} from "@alepha/ui/table";
import { currentProjectAtom } from "@lore/core/web";
import { type Page, z } from "alepha";
import { useClient, useQuery, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link, useRouter } from "alepha/react/router";
import {
  CircleDot,
  CirclePlay,
  CircleX,
  Clock,
  GitBranch,
  Hand,
  History,
  Workflow,
  Zap,
} from "lucide-react";

import type { CiPipelineController } from "../../../../../api/controllers/CiPipelineController.ts";
import type { CiRunController } from "../../../../../api/controllers/CiRunController.ts";
import type { CodeBrowserController } from "../../../../../api/controllers/CodeBrowserController.ts";
import type { CiRunSummary } from "../../../../../api/schemas/ciRunSummarySchema.ts";
import {
  CI_RUN_EVENTS,
  CI_RUN_STATUSES,
  type CiRunEvent,
  type CiRunSort,
  type CiRunStatus,
} from "../../../../../api/schemas/ciRunValues.ts";
import { formatCiDuration } from "../code/ci/ciLogParser.ts";
import { CiStatusBadge } from "../code/ci/CiStatusBadge.tsx";
import { CI_TRIGGER_LABEL_KEYS } from "../code/ci/ciTriggers.ts";

/**
 * The API's page limit: a page size the table offers past it would silently
 * show fewer runs than it says.
 */
const MAX_PAGE_SIZE = 100;

export interface ProjectSettingsPipelineRunsPageProps {
  projectId?: number;
}

/**
 * Settings > Pipelines > Runs (`/<project>/settings/pipelines/runs`, #E231,
 * #Q5634, #Q5694, #Q6129, #Q6206): the CI runs, paged by the server so the oldest one
 * can be reached, filtered from the URL, each opening its live step logs.
 */
const ProjectSettingsPipelineRunsPage = (
  props: ProjectSettingsPipelineRunsPageProps,
) => {
  const { tr } = useI18n();
  const router = useRouter();
  const pipelineApi = useClient<CiPipelineController>();
  const runApi = useClient<CiRunController>();
  const codeApi = useClient<CodeBrowserController>();
  const [project] = useStore(currentProjectAtom);

  const projectId = props.projectId ?? project?.id;
  const projectSlug = project?.slug ?? "";

  const pipelinesQuery = useQuery(
    {
      key: ["ci-pipelines", projectId],
      enabled: Boolean(projectId),
      handler: () =>
        pipelineApi.listCiPipelines({
          params: { projectId: projectId! },
        }),
      onError: () => {},
    },
    [projectId],
  );

  const repoQuery = useQuery(
    {
      key: ["ci-settings-repo", projectId],
      enabled: Boolean(projectId),
      handler: () =>
        codeApi.getGitRepository({ params: { projectId: projectId! } }),
      onError: () => {},
    },
    [projectId],
  );
  const defaultBranch = repoQuery.data?.repository.defaultBranch ?? "main";

  if (!projectId) return null;

  const filterFields = {
    search: { preset: "search" },
    pipeline: {
      schema: z.string().max(63),
      label: tr("code.ci.runs.col.pipeline"),
      icon: Workflow,
      mode: "default",
      items: (pipelinesQuery.data?.pipelines ?? []).map((pipeline) => ({
        value: pipeline.slug,
        label: pipeline.name,
      })),
      control: { clearLabel: tr("code.ci.runs.allPipelines") },
    },
    ref: {
      schema: z.string().max(255),
      label: tr("code.ci.runs.col.ref"),
      description: tr("code.ci.runs.filterRef"),
      placeholder: tr("code.ci.runs.filterRef"),
      icon: GitBranch,
      column: "ref",
    },
    event: {
      schema: z.enum(CI_RUN_EVENTS),
      label: tr("code.ci.runs.col.event"),
      icon: Zap,
      column: "event",
      optionLabel: (event: CiRunEvent) => tr(CI_TRIGGER_LABEL_KEYS[event]),
      control: { clearLabel: tr("code.ci.runs.allEvents") },
    },
    status: {
      schema: z.array(z.enum(CI_RUN_STATUSES)),
      label: tr("code.ci.runs.col.status"),
      icon: CircleDot,
      column: "status",
      optionLabel: (status: CiRunStatus) => tr(`code.ci.status.${status}`),
      control: { clearLabel: tr("code.ci.runs.allStatuses") },
    },
  } satisfies DataTableFilterFields;

  const presets: DataTablePreset<typeof filterFields>[] = [
    {
      key: "active",
      label: tr("code.ci.runs.preset.active"),
      hint: tr("code.ci.runs.preset.active.hint"),
      icon: CirclePlay,
      values: { status: ["queued", "running"] },
    },
    {
      key: "failed",
      label: tr("code.ci.status.failed"),
      hint: tr("code.ci.runs.preset.failed.hint"),
      icon: CircleX,
      values: { status: ["failed"] },
    },
    {
      key: "branch",
      label: tr("code.ci.runs.preset.branch"),
      hint: tr("code.ci.runs.preset.branch.hint", { args: [defaultBranch] }),
      icon: GitBranch,
      values: { ref: defaultBranch },
    },
    {
      key: "manual",
      label: tr("code.ci.runs.preset.manual"),
      hint: tr("code.ci.runs.preset.manual.hint"),
      icon: Hand,
      values: { event: "dispatch" },
    },
  ];

  const fetchRuns = async (options: {
    page: number;
    size: number;
    sort?: string;
    filters?: DataTableFilterValues<typeof filterFields>;
  }): Promise<Page<CiRunSummary>> => {
    const filters = options.filters ?? {};
    const size = Math.min(options.size, MAX_PAGE_SIZE);
    const { runs, total = 0 } = await runApi.listCiRuns({
      params: { projectId },
      query: {
        page: options.page,
        limit: size,
        ...(options.sort ? { sort: options.sort as CiRunSort } : {}),
        ...(filters.search?.trim() ? { search: filters.search.trim() } : {}),
        ...(filters.pipeline ? { pipeline: filters.pipeline } : {}),
        ...(filters.ref?.trim() ? { ref: filters.ref.trim() } : {}),
        ...(filters.event ? { event: filters.event } : {}),
        ...(filters.status?.length ? { status: filters.status.join(",") } : {}),
      },
    });
    const offset = options.page * size;
    return {
      content: runs,
      page: {
        number: options.page,
        size,
        offset,
        numberOfElements: runs.length,
        totalElements: total,
        totalPages: Math.max(1, Math.ceil(total / size)),
        isEmpty: runs.length === 0,
        isFirst: options.page === 0,
        isLast: offset + size >= total,
      },
    };
  };

  const runParams = (run: CiRunSummary) => ({
    params: { projectSlug, runId: run.id },
  });

  return (
    <div
      className="-m-4 flex min-h-0 flex-1 flex-col md:-m-6"
      data-testid="settings-pipeline-runs"
    >
      <DataTable<CiRunSummary, typeof filterFields>
        className="min-h-0 flex-1"
        flat
        persistenceKey={`lor.ci-runs.${projectId}`}
        refreshOnFocus
        fetch={fetchRuns}
        filters={{
          fields: filterFields,
          fromQuery: true,
          presets: {
            items: presets,
            all: { label: tr("code.ci.runs.preset.all") },
          },
        }}
        emptyState={{
          icon: History,
          title: tr("code.ci.runs.none"),
          description: tr("code.ci.runs.noneDescription"),
        }}
        noMatchState={{ title: tr("code.ci.runs.empty") }}
        onRowClick={(run) =>
          void router.push("projectSettingsPipelineRun", runParams(run))
        }
        columns={{
          status: {
            label: tr("code.ci.runs.col.status"),
            mobile: "badge",
            cell: (run) => <CiStatusBadge status={run.status} />,
          },
          runNumber: {
            label: tr("code.ci.runs.col.run"),
            sortable: true,
            sortKey: "pipelineName",
            mobile: "title",
            cell: (run) => (
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="flex min-w-0 items-center gap-2">
                  <Link
                    href={router.path(
                      "projectSettingsPipelineRun",
                      runParams(run),
                    )}
                    onClick={(event) => event.stopPropagation()}
                    className="flex max-w-80 min-w-0 items-center"
                    title={`#${run.runNumber} ${run.pipelineName}`}
                    aria-label={`#${run.runNumber} ${run.pipelineName}`}
                  >
                    <span className="text-muted-foreground mr-2 font-mono text-xs tabular-nums">
                      #{run.runNumber}
                    </span>
                    <span
                      className={cn(
                        textLinkUnderlineClassName,
                        "truncate font-medium",
                      )}
                    >
                      {run.pipelineName}
                    </span>
                  </Link>
                  {run.parentJobId && (
                    <Badge variant="outline">
                      {tr("code.ci.runs.childOf", {
                        args: [run.parentJobId.slice(0, 8)],
                      })}
                    </Badge>
                  )}
                </span>
                {run.status === "queued" && run.queueReason && (
                  <span
                    data-testid="ci-run-queue-reason"
                    className="text-warning-text inline-flex max-w-80 min-w-0 items-center gap-1.5 text-xs"
                    title={run.queueReason}
                  >
                    <Clock className="size-3 shrink-0" />
                    <span className="truncate">{run.queueReason}</span>
                  </span>
                )}
              </span>
            ),
          },
          event: {
            label: tr("code.ci.runs.col.event"),
            mobile: "detail",
            cell: (run) => (
              <Badge variant="secondary">
                {tr(CI_TRIGGER_LABEL_KEYS[run.event])}
              </Badge>
            ),
          },
          ref: {
            label: tr("code.ci.runs.col.ref"),
            mobile: "body",
            className: "max-w-64",
            cell: (run) => (
              <span className="text-muted-foreground flex min-w-0 items-center gap-2 text-xs">
                <GitBranch className="size-3 shrink-0" />
                <span className="truncate font-mono" title={run.ref}>
                  {run.ref}
                </span>
                {run.pullRequestNumber && (
                  <span className="shrink-0">PR #{run.pullRequestNumber}</span>
                )}
              </span>
            ),
          },
          sha: {
            label: tr("code.ci.runs.col.commit"),
            mobile: "detail",
            priority: 4,
            cell: (run) => (
              <span
                className="text-muted-foreground font-mono text-xs"
                title={run.sha}
              >
                {run.sha.slice(0, 7)}
              </span>
            ),
          },
          duration: {
            label: tr("code.ci.runs.col.duration"),
            mobile: "detail",
            align: "right",
            cell: (run) => (
              <span className="text-muted-foreground text-xs tabular-nums">
                {formatCiDuration(
                  run.startedAt && run.endedAt
                    ? Date.parse(run.endedAt) - Date.parse(run.startedAt)
                    : null,
                )}
              </span>
            ),
          },
          createdAt: {
            label: tr("code.ci.runs.col.created"),
            sortable: true,
            // Runs are numbered as they are created.
            sortKey: "runNumber",
            mobile: "meta",
            cell: (run) => (
              <TimeAgo
                value={run.createdAt}
                className="text-muted-foreground whitespace-nowrap"
              />
            ),
          },
        }}
      />
    </div>
  );
};

export default ProjectSettingsPipelineRunsPage;
