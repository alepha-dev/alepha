import { Badge, cn, textLinkUnderlineClassName, TimeAgo } from "@alepha/ui";
import { DataTable, type DataTableFilterFields } from "@alepha/ui/table";
import { canInProject, currentProjectAtom } from "@lore/core/web";
import { z } from "alepha";
import { useClient, useQuery, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link, useRouter } from "alepha/react/router";
import {
  Pencil,
  Play,
  Plus,
  Power,
  PowerOff,
  ToggleLeft,
  Trash2,
  Workflow,
  Zap,
} from "lucide-react";
import { useState } from "react";

import type { CiPipelineController } from "../../../../../api/controllers/CiPipelineController.ts";
import type { CodeBrowserController } from "../../../../../api/controllers/CodeBrowserController.ts";
import type { CiPipeline } from "../../../../../api/schemas/ciPipelineSchema.ts";
import { CiDispatchDialog } from "../code/ci/CiDispatchDialog.tsx";
import { formatCiDuration } from "../code/ci/ciLogParser.ts";
import { CiStatusBadge } from "../code/ci/CiStatusBadge.tsx";
import {
  CI_PIPELINE_TRIGGERS,
  CI_TRIGGER_LABEL_KEYS,
  type CiPipelineTrigger,
} from "../code/ci/ciTriggers.ts";
import { useCiPipelineActions } from "../code/ci/useCiPipelineActions.ts";

export interface ProjectSettingsPipelinesPageProps {
  projectId?: number;
}

const stepCount = (pipeline: CiPipeline): number =>
  Object.values(pipeline.jobs).reduce((sum, job) => sum + job.steps.length, 0);

/**
 * What a trigger is narrowed to: its branches or tags, none when it takes them
 * all, or the times of a schedule.
 */
const triggerRefs = (
  pipeline: CiPipeline,
  trigger: CiPipelineTrigger,
): string[] =>
  (trigger === "push"
    ? pipeline.triggers.push?.branches
    : trigger === "tag"
      ? pipeline.triggers.tag?.tags
      : trigger === "schedule" && pipeline.triggers.schedule
        ? [pipeline.triggers.schedule.cron]
        : undefined) ?? [];

/**
 * Settings > Pipelines > Pipelines (`/<project>/settings/pipelines`, #E231,
 * #Q5634, #Q5694, #Q6129, #Q6206): the DB-defined CI pipelines with their last
 * run, searched, filtered and sorted, each run, enabled or disabled, edited and deleted from its row.
 * Creating and editing have a page of their own.
 */
const ProjectSettingsPipelinesPage = (
  props: ProjectSettingsPipelinesPageProps,
) => {
  const { tr } = useI18n();
  const router = useRouter();
  const codeApi = useClient<CodeBrowserController>();
  const pipelineApi = useClient<CiPipelineController>();
  const [project] = useStore(currentProjectAtom);

  const projectId = props.projectId ?? project?.id;
  const projectSlug = project?.slug ?? "";
  const canAdmin = project ? canInProject(project, "code:admin") : false;
  const canRun = project ? canInProject(project, "ci:run") : false;

  const [dispatchPipeline, setDispatchPipeline] = useState<CiPipeline | null>(
    null,
  );

  const repoQuery = useQuery(
    {
      key: ["ci-settings-repo", projectId],
      enabled: Boolean(projectId),
      handler: () =>
        codeApi.getGitRepository({
          params: { projectId: projectId! },
        }),
      onError: () => {},
    },
    [projectId],
  );
  const defaultBranch = repoQuery.data?.repository.defaultBranch ?? "main";

  const pipelinesQuery = useQuery(
    {
      key: ["ci-pipelines", projectId],
      enabled: Boolean(projectId),
      refetchOnFocus: true,
      handler: () =>
        pipelineApi.listCiPipelines({
          params: { projectId: projectId! },
        }),
    },
    [projectId],
  );

  const actions = useCiPipelineActions(projectId);
  // Its own, so that the bar still acts while a row's request runs: a call to
  // an action already running is dropped. The bar disables itself meanwhile.
  const bulk = useCiPipelineActions(projectId);

  if (!projectId) return null;

  const editParams = (pipeline: CiPipeline) => ({
    params: { projectSlug, pipelineSlug: pipeline.slug },
  });

  const runnable = (pipeline: CiPipeline) =>
    canRun && pipeline.enabled && Boolean(pipeline.triggers.dispatch);

  const filterFields = {
    search: { preset: "search" },
    trigger: {
      schema: z.array(z.enum(CI_PIPELINE_TRIGGERS)),
      label: tr("code.ci.pipelines.col.triggers"),
      icon: Zap,
      column: "triggers",
      optionLabel: (trigger: CiPipelineTrigger) =>
        tr(CI_TRIGGER_LABEL_KEYS[trigger]),
      control: { clearLabel: tr("code.ci.pipelines.allTriggers") },
    },
    state: {
      schema: z.enum(["enabled", "disabled"]),
      label: tr("code.ci.pipelines.col.state"),
      icon: ToggleLeft,
      column: "enabled",
      optionLabel: (state: "enabled" | "disabled") =>
        tr(
          state === "enabled"
            ? "code.ci.pipeline.enabled"
            : "code.ci.pipeline.disabled",
        ),
      control: { clearLabel: tr("code.ci.pipelines.allStates") },
    },
  } satisfies DataTableFilterFields;

  return (
    <div
      className="-m-4 flex min-h-0 flex-1 flex-col md:-m-6"
      data-testid="settings-pipelines"
    >
      <DataTable<CiPipeline, typeof filterFields>
        className="min-h-0 flex-1"
        flat
        priorityWidths={{ 3: 1020, 4: 1100, 5: 1180 }}
        persistenceKey={`lor.ci-pipelines.${projectId}`}
        data={pipelinesQuery.data?.pipelines ?? []}
        query={pipelinesQuery}
        defaultSort={{ field: "name", direction: "asc" }}
        filters={{ fields: filterFields, fromQuery: true }}
        filter={(pipeline, filters) => {
          const needle = (filters.search ?? "").trim().toLowerCase();
          if (
            needle &&
            !pipeline.name.toLowerCase().includes(needle) &&
            !pipeline.slug.includes(needle) &&
            !Object.entries(pipeline.jobs).some(
              ([key, job]) =>
                key.toLowerCase().includes(needle) ||
                job.name?.toLowerCase().includes(needle),
            )
          ) {
            return false;
          }
          if (
            filters.trigger?.length &&
            !filters.trigger.some((trigger) => pipeline.triggers[trigger])
          ) {
            return false;
          }
          return (
            !filters.state || pipeline.enabled === (filters.state === "enabled")
          );
        }}
        emptyState={{
          icon: Workflow,
          title: tr("code.ci.pipelines.empty"),
          description: tr("code.ci.pipelines.emptyDescription"),
        }}
        noMatchState={{ title: tr("code.ci.pipelines.noMatch") }}
        actions={
          canAdmin
            ? [
                {
                  icon: Plus,
                  label: tr("code.ci.pipelines.new"),
                  onClick: () =>
                    void router.push("projectSettingsPipelineCreate", {
                      params: { projectSlug },
                    }),
                },
              ]
            : undefined
        }
        onRowClick={
          canAdmin
            ? (pipeline) =>
                void router.push(
                  "projectSettingsPipelineEdit",
                  editParams(pipeline),
                )
            : undefined
        }
        bulkActions={
          canAdmin
            ? [
                {
                  icon: Power,
                  label: tr("code.ci.pipeline.enable"),
                  visible: (selected) => selected.some((it) => !it.enabled),
                  onClick: (selected, ctx) =>
                    bulk.setEnabled(selected, true, ctx),
                },
                {
                  icon: PowerOff,
                  label: tr("code.ci.pipeline.disable"),
                  visible: (selected) => selected.some((it) => it.enabled),
                  onClick: (selected, ctx) =>
                    bulk.setEnabled(selected, false, ctx),
                },
                {
                  icon: Trash2,
                  label: tr("code.ci.pipeline.delete"),
                  destructive: true,
                  onClick: (selected, ctx) => bulk.remove(selected, ctx),
                },
              ]
            : undefined
        }
        columns={{
          name: {
            label: tr("code.ci.pipelines.col.name"),
            sortable: true,
            mobile: "title",
            cell: (pipeline) => (
              <span className="flex min-w-0 flex-col">
                {canAdmin ? (
                  <Link
                    href={router.path(
                      "projectSettingsPipelineEdit",
                      editParams(pipeline),
                    )}
                    onClick={(event) => event.stopPropagation()}
                    className={cn(
                      textLinkUnderlineClassName,
                      "max-w-56 truncate font-medium",
                    )}
                    title={pipeline.name}
                  >
                    {pipeline.name}
                  </Link>
                ) : (
                  <span
                    className="max-w-56 truncate font-medium"
                    title={pipeline.name}
                  >
                    {pipeline.name}
                  </span>
                )}
                <span className="text-muted-foreground truncate font-mono text-xs">
                  {pipeline.slug}
                </span>
              </span>
            ),
          },
          triggers: {
            label: tr("code.ci.pipelines.col.triggers"),
            mobile: "body",
            cell: (pipeline) => (
              <span className="flex flex-wrap items-center gap-1.5 md:flex-nowrap">
                {CI_PIPELINE_TRIGGERS.filter(
                  (trigger) => pipeline.triggers[trigger],
                ).map((trigger) => {
                  const refs = triggerRefs(pipeline, trigger);
                  return (
                    <span
                      key={trigger}
                      className="flex items-center gap-1.5"
                      title={refs.join(", ") || undefined}
                    >
                      <Badge variant="secondary">
                        {tr(CI_TRIGGER_LABEL_KEYS[trigger])}
                      </Badge>
                      {refs.length > 0 && (
                        <span className="text-muted-foreground max-w-28 truncate font-mono text-xs">
                          {refs[0]}
                          {refs.length > 1 ? ` +${refs.length - 1}` : ""}
                        </span>
                      )}
                    </span>
                  );
                })}
              </span>
            ),
          },
          jobs: {
            label: tr("code.ci.pipelines.col.jobs"),
            sortable: true,
            sortValue: (pipeline) => Object.keys(pipeline.jobs).length,
            mobile: "detail",
            align: "right",
            priority: 4,
            cell: (pipeline) => (
              <span
                className="text-muted-foreground tabular-nums"
                title={Object.entries(pipeline.jobs)
                  .map(([key, job]) => job.name ?? key)
                  .join(", ")}
              >
                {Object.keys(pipeline.jobs).length}
              </span>
            ),
          },
          steps: {
            label: tr("code.ci.pipelines.col.steps"),
            sortable: true,
            sortValue: stepCount,
            mobile: "detail",
            align: "right",
            priority: 5,
            cell: (pipeline) => (
              <span className="text-muted-foreground tabular-nums">
                {stepCount(pipeline)}
              </span>
            ),
          },
          lastRun: {
            label: tr("code.ci.pipelines.col.lastRun"),
            sortable: true,
            sortValue: (pipeline) => pipeline.lastRun?.runNumber ?? 0,
            mobile: "body",
            cell: ({ lastRun }) =>
              lastRun ? (
                <span
                  className="flex items-center gap-2 text-sm whitespace-nowrap"
                  data-testid="ci-pipeline-last-run"
                >
                  <CiStatusBadge status={lastRun.status} />
                  <Link
                    href={router.path("projectSettingsPipelineRun", {
                      params: { projectSlug, runId: lastRun.id },
                    })}
                    onClick={(event) => event.stopPropagation()}
                    className={cn(textLinkUnderlineClassName, "tabular-nums")}
                  >
                    #{lastRun.runNumber}
                  </Link>
                  <TimeAgo
                    value={lastRun.createdAt}
                    className="text-muted-foreground"
                  />
                </span>
              ) : (
                <span className="text-muted-foreground text-sm">
                  {tr("code.ci.pipelines.neverRun")}
                </span>
              ),
          },
          duration: {
            label: tr("code.ci.runs.col.duration"),
            mobile: "detail",
            align: "right",
            priority: 3,
            cell: ({ lastRun }) => (
              <span className="text-muted-foreground tabular-nums">
                {lastRun?.startedAt && lastRun.endedAt
                  ? formatCiDuration(
                      Date.parse(lastRun.endedAt) -
                        Date.parse(lastRun.startedAt),
                    )
                  : null}
              </span>
            ),
          },
          enabled: {
            label: tr("code.ci.pipelines.col.state"),
            sortable: true,
            mobile: "badge",
            cell: (pipeline) => (
              <Badge
                variant="tint"
                tone={pipeline.enabled ? "success" : "neutral"}
              >
                {tr(
                  pipeline.enabled
                    ? "code.ci.pipeline.enabled"
                    : "code.ci.pipeline.disabled",
                )}
              </Badge>
            ),
          },
        }}
        rowActions={(pipeline) => [
          ...(runnable(pipeline)
            ? [
                {
                  icon: Play,
                  label: tr("code.ci.pipeline.run"),
                  primary: true,
                  onClick: (row: CiPipeline) => setDispatchPipeline(row),
                },
              ]
            : []),
          ...(canAdmin
            ? [
                {
                  icon: Pencil,
                  label: tr("code.ci.pipeline.edit"),
                  onClick: (row: CiPipeline) =>
                    void router.push(
                      "projectSettingsPipelineEdit",
                      editParams(row),
                    ),
                },
                {
                  icon: pipeline.enabled ? PowerOff : Power,
                  label: pipeline.enabled
                    ? tr("code.ci.pipeline.disable")
                    : tr("code.ci.pipeline.enable"),
                  separatorAfter: true,
                  disabled: () => actions.loading || bulk.loading,
                  onClick: (row: CiPipeline) =>
                    actions.setEnabled([row], !row.enabled),
                },
                {
                  icon: Trash2,
                  label: tr("code.ci.pipeline.delete"),
                  destructive: true,
                  disabled: () => actions.loading || bulk.loading,
                  onClick: (row: CiPipeline) => actions.remove([row]),
                },
              ]
            : []),
        ]}
      />

      <CiDispatchDialog
        key={dispatchPipeline?.id ?? "dispatch-closed"}
        open={Boolean(dispatchPipeline)}
        onOpenChange={(open) => {
          if (!open) setDispatchPipeline(null);
        }}
        projectId={projectId}
        defaultBranch={defaultBranch}
        pipeline={dispatchPipeline}
        onDispatched={(run) => {
          void router.push("projectSettingsPipelineRun", {
            params: { projectSlug, runId: run.id },
          });
        }}
      />
    </div>
  );
};

export default ProjectSettingsPipelinesPage;
