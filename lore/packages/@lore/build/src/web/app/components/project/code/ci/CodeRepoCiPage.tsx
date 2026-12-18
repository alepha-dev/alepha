import {
  Badge,
  Button,
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Input,
  TimeAgo,
  useDialog,
  useToast,
} from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import { canInProject, currentProjectAtom } from "@lore/core/web";
import { z } from "alepha";
import {
  useAction,
  useClient,
  useQuery,
  useQueryClient,
  useStore,
} from "alepha/react";
import { useForm, useFormValues } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { Link, useRouter } from "alepha/react/router";
import {
  GitBranch,
  History,
  Pencil,
  Play,
  Plus,
  Power,
  Trash2,
  Workflow,
} from "lucide-react";
import { useState } from "react";

import type { CiPipelineController } from "../../../../../../api/controllers/CiPipelineController.ts";
import type { CiRunController } from "../../../../../../api/controllers/CiRunController.ts";
import type { CiPipeline } from "../../../../../../api/schemas/ciPipelineSchema.ts";
import type {
  CiRunEvent,
  CiRunStatus,
} from "../../../../../../api/schemas/ciRunValues.ts";
import { currentCodeRepoAtom } from "../../../../atoms/currentCodeRepoAtom.ts";
import { CiDispatchDialog } from "./CiDispatchDialog.tsx";
import { formatCiDuration } from "./ciLogParser.ts";
import { CiPipelineEditorDialog } from "./CiPipelineEditorDialog.tsx";
import { CiStatusBadge } from "./CiStatusBadge.tsx";

const ciRunsFilterSchema = z.object({
  pipeline: z.string().optional(),
  event: z.string().optional(),
  status: z.string().optional(),
});

export interface CodeRepoCiPageProps {
  projectId?: number;
}

/**
 * `/<project>/code/<repo>/ci` (#E231, #Q5508): DB-defined CI pipelines list
 * (with create/edit, enable toggle, manual dispatch, delete) and filtered CI
 * runs table.
 */
const CodeRepoCiPage = (props: CodeRepoCiPageProps) => {
  const { tr } = useI18n();
  const dialog = useDialog();
  const toast = useToast();
  const router = useRouter();
  const queryClient = useQueryClient();
  const pipelineApi = useClient<CiPipelineController>();
  const runApi = useClient<CiRunController>();
  const [project] = useStore(currentProjectAtom);
  const [detail] = useStore(currentCodeRepoAtom);

  const projectId = props.projectId ?? project?.id;
  const projectSlug = project?.slug ?? "";
  const repoSlug = detail?.repository.slug ?? "";
  const defaultBranch = detail?.repository.defaultBranch ?? "main";

  const canAdmin = project ? canInProject(project, "code:admin") : false;
  const canRun = project ? canInProject(project, "ci:run") : false;

  const [editorOpen, setEditorOpen] = useState(false);
  const [editingPipeline, setEditingPipeline] = useState<CiPipeline | null>(
    null,
  );
  const [dispatchPipeline, setDispatchPipeline] = useState<CiPipeline | null>(
    null,
  );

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

  const pipelinesKey = ["ci-pipelines", projectId, repoSlug];
  const runsKey = [
    "ci-runs",
    projectId,
    repoSlug,
    pipelineFilter,
    refFilter,
    eventFilter,
    statusFilter,
  ];

  const pipelinesQuery = useQuery(
    {
      key: pipelinesKey,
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
      key: runsKey,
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

  const toggleAction = useAction<[pipeline: CiPipeline], void>(
    {
      handler: async (_ctx, pipeline) => {
        if (!projectId || !repoSlug) return;
        await pipelineApi.updateCiPipeline({
          params: { projectId, slug: repoSlug, pipelineSlug: pipeline.slug },
          body: { enabled: !pipeline.enabled },
        });
        queryClient.invalidate(pipelinesKey);
      },
    },
    [projectId, repoSlug],
  );

  const deleteAction = useAction<[pipeline: CiPipeline], void>(
    {
      handler: async (_ctx, pipeline) => {
        if (!projectId || !repoSlug) return;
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
          params: { projectId, slug: repoSlug, pipelineSlug: pipeline.slug },
        });
        queryClient.invalidate(pipelinesKey);
        toast.success(
          tr("code.ci.pipeline.deleted", { args: [pipeline.name] }),
        );
      },
    },
    [projectId, repoSlug],
  );

  if (!projectId || !repoSlug) return null;

  const pipelines = pipelinesQuery.data?.pipelines ?? [];
  const runs = runsQuery.data?.runs ?? [];

  return (
    <div className="flex flex-col gap-6 p-4" data-testid="code-ci">
      <section className="flex flex-col gap-3">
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
                    {canRun &&
                      pipeline.enabled &&
                      pipeline.triggers.dispatch && (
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
      </section>

      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold">
            {tr("code.ci.runs.title")}
          </h2>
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
              const runHref = `/${projectSlug}/code/${repoSlug}/ci/runs/${run.id}`;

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
      </section>

      <CiPipelineEditorDialog
        key={editingPipeline?.id ?? (editorOpen ? "new-open" : "new-closed")}
        open={editorOpen}
        onOpenChange={setEditorOpen}
        projectId={projectId}
        repoSlug={repoSlug}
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
        repoSlug={repoSlug}
        defaultBranch={defaultBranch}
        pipeline={dispatchPipeline}
        onDispatched={(run) => {
          queryClient.invalidate(runsKey);
          void router.push("codeRepoCiRun", {
            params: { projectSlug, repoSlug, runId: run.id },
          });
        }}
      />
    </div>
  );
};

export default CodeRepoCiPage;
