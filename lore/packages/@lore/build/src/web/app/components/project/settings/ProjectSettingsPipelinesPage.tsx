import {
  Badge,
  Button,
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  useDialog,
  useToast,
} from "@alepha/ui";
import { canInProject, currentProjectAtom } from "@lore/core/web";
import {
  useAction,
  useClient,
  useQuery,
  useQueryClient,
  useStore,
} from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useRouter } from "alepha/react/router";
import { Pencil, Play, Plus, Power, Trash2, Workflow } from "lucide-react";
import { useState } from "react";

import type { CiPipelineController } from "../../../../../api/controllers/CiPipelineController.ts";
import type { CodeBrowserController } from "../../../../../api/controllers/CodeBrowserController.ts";
import type { CiPipeline } from "../../../../../api/schemas/ciPipelineSchema.ts";
import { CiDispatchDialog } from "../code/ci/CiDispatchDialog.tsx";
import { CiPipelineEditorDialog } from "../code/ci/CiPipelineEditorDialog.tsx";

export interface ProjectSettingsPipelinesPageProps {
  projectId?: number;
}

/**
 * Settings > Pipelines > Pipelines (`/<project>/settings/pipelines`, #E231,
 * #Q5634, #Q5694): DB-defined CI pipelines list with create/edit, enable
 * toggle, manual dispatch, and delete.
 */
const ProjectSettingsPipelinesPage = (
  props: ProjectSettingsPipelinesPageProps,
) => {
  const { tr } = useI18n();
  const dialog = useDialog();
  const toast = useToast();
  const router = useRouter();
  const queryClient = useQueryClient();
  const codeApi = useClient<CodeBrowserController>();
  const pipelineApi = useClient<CiPipelineController>();
  const [project] = useStore(currentProjectAtom);

  const projectId = props.projectId ?? project?.id;
  const projectSlug = project?.slug ?? "";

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

  const canAdmin = project ? canInProject(project, "code:admin") : false;
  const canRun = project ? canInProject(project, "ci:run") : false;

  const [editorOpen, setEditorOpen] = useState(false);
  const [editingPipeline, setEditingPipeline] = useState<CiPipeline | null>(
    null,
  );
  const [dispatchPipeline, setDispatchPipeline] = useState<CiPipeline | null>(
    null,
  );

  const pipelinesKey = ["ci-pipelines", projectId];

  const pipelinesQuery = useQuery(
    {
      key: pipelinesKey,
      enabled: Boolean(projectId),
      handler: () =>
        pipelineApi.listCiPipelines({
          params: { projectId: projectId! },
        }),
    },
    [projectId],
  );

  const toggleAction = useAction<[pipeline: CiPipeline], void>(
    {
      handler: async (_ctx, pipeline) => {
        if (!projectId) return;
        await pipelineApi.updateCiPipeline({
          params: { projectId, pipelineSlug: pipeline.slug },
          body: { enabled: !pipeline.enabled },
        });
        queryClient.invalidate(pipelinesKey);
      },
    },
    [projectId],
  );

  const deleteAction = useAction<[pipeline: CiPipeline], void>(
    {
      handler: async (_ctx, pipeline) => {
        if (!projectId) return;
        const ok = await dialog.confirm({
          title: tr("code.ci.pipeline.deleteTitle"),
          description: tr("code.ci.pipeline.deleteDescription", {
            args: [pipeline.name],
          }),
          confirmLabel: tr("code.ci.pipeline.delete"),
          destructive: true,
        });
        if (!ok) return;
        await pipelineApi.deleteCiPipeline({
          params: { projectId, pipelineSlug: pipeline.slug },
        });
        queryClient.invalidate(pipelinesKey);
        toast.success(
          tr("code.ci.pipeline.deleted", { args: [pipeline.name] }),
        );
      },
    },
    [projectId],
  );

  if (!projectId) return null;

  const pipelines = pipelinesQuery.data?.pipelines ?? [];

  return (
    <div className="flex flex-col gap-4" data-testid="settings-pipelines">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Workflow className="text-muted-foreground size-4" />
          <h2 className="text-base font-semibold">
            {tr("code.ci.pipelines.title")}
          </h2>
        </div>
        {canAdmin && (
          <Button
            type="button"
            size="sm"
            onClick={() => {
              setEditingPipeline(null);
              setEditorOpen(true);
            }}
          >
            <Plus className="mr-1.5 size-3.5" />
            {tr("code.ci.pipelines.new")}
          </Button>
        )}
      </div>

      {pipelines.length === 0 ? (
        <div className="bg-card rounded-md border">
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Workflow />
              </EmptyMedia>
              <EmptyTitle>{tr("code.ci.pipelines.empty")}</EmptyTitle>
            </EmptyHeader>
          </Empty>
        </div>
      ) : (
        <div className="bg-card divide-border divide-y rounded-md border">
          {pipelines.map((pipeline) => {
            const triggerLabels: string[] = [];
            if (pipeline.triggers.pull_request) {
              triggerLabels.push(tr("code.ci.trigger.pullRequest"));
            }
            if (pipeline.triggers.push) {
              triggerLabels.push(tr("code.ci.trigger.push"));
            }
            if (pipeline.triggers.tag) {
              triggerLabels.push(tr("code.ci.trigger.tag"));
            }
            if (pipeline.triggers.dispatch) {
              triggerLabels.push(tr("code.ci.trigger.dispatch"));
            }

            return (
              <div
                key={pipeline.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
              >
                <div className="flex min-w-0 flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{pipeline.name}</span>
                    <span className="text-muted-foreground font-mono text-xs">
                      {pipeline.slug}
                    </span>
                    {!pipeline.enabled && (
                      <Badge variant="outline">
                        {tr("code.ci.pipeline.disabled")}
                      </Badge>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {triggerLabels.map((label) => (
                      <Badge key={label} variant="secondary">
                        {label}
                      </Badge>
                    ))}
                    <span className="text-muted-foreground text-xs">
                      {tr("code.ci.pipeline.jobCount", {
                        args: [String(Object.keys(pipeline.jobs).length)],
                      })}
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-1.5">
                  {canRun && pipeline.enabled && pipeline.triggers.dispatch && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outlined"
                      onClick={() => setDispatchPipeline(pipeline)}
                    >
                      <Play className="mr-1 size-3.5" />
                      {tr("code.ci.pipeline.run")}
                    </Button>
                  )}
                  {canAdmin && (
                    <>
                      <Button
                        type="button"
                        size="sm"
                        variant="minimal"
                        loading={toggleAction.loading}
                        onClick={() => toggleAction.run(pipeline)}
                        title={
                          pipeline.enabled
                            ? tr("code.ci.pipeline.disable")
                            : tr("code.ci.pipeline.enable")
                        }
                      >
                        <Power className="size-3.5" />
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="minimal"
                        onClick={() => {
                          setEditingPipeline(pipeline);
                          setEditorOpen(true);
                        }}
                        title={tr("code.ci.pipeline.edit")}
                      >
                        <Pencil className="size-3.5" />
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="minimal"
                        loading={deleteAction.loading}
                        onClick={() => deleteAction.run(pipeline)}
                        title={tr("code.ci.pipeline.delete")}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <CiPipelineEditorDialog
        key={editingPipeline?.id ?? (editorOpen ? "new-open" : "new-closed")}
        open={editorOpen}
        onOpenChange={setEditorOpen}
        projectId={projectId}
        pipeline={editingPipeline}
        onSaved={() => {
          queryClient.invalidate(pipelinesKey);
        }}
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
