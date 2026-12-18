import { Badge, Button, cn, TimeAgo, useToast } from "@alepha/ui";
import { canInProject, currentProjectAtom } from "@lore/core/web";
import {
  useAction,
  useClient,
  useQuery,
  useQueryClient,
  useStore,
} from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link, useRouter } from "alepha/react/router";
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  GitBranch,
  RotateCcw,
  Server,
  Square,
} from "lucide-react";
import { useState } from "react";

import type { CiRunController } from "../../../../../../api/controllers/CiRunController.ts";
import type { CiJob } from "../../../../../../api/schemas/ciJobSchema.ts";
import { currentCodeRepoAtom } from "../../../../atoms/currentCodeRepoAtom.ts";
import { formatCiDuration, parseCiStepLogs } from "./ciLogParser.ts";
import { CiStatusBadge } from "./CiStatusBadge.tsx";

export interface CodeRepoCiRunPageProps {
  repoSlug?: string;
  runId: string;
  initialJobId?: string;
}

/**
 * Settings > Pipelines > Runs > Run detail
 * (`/<project>/settings/pipelines/runs/:repoSlug/:runId?job=<jobId>`, #E231, #Q5634):
 * DAG job graph/list with machine slug, duration, status, Cancel/Rerun/Rerun
 * failed actions, and live streaming collapsible step logs parsed from Bay's
 * `::group::` / `::endgroup::` markers on merged `stdout`.
 */
const CodeRepoCiRunPage = (props: CodeRepoCiRunPageProps) => {
  const { tr } = useI18n();
  const toast = useToast();
  const router = useRouter();
  const queryClient = useQueryClient();
  const runApi = useClient<CiRunController>();
  const [project] = useStore(currentProjectAtom);
  const [detail] = useStore(currentCodeRepoAtom);

  const projectId = project?.id;
  const projectSlug = project?.slug ?? "";
  const repoSlug = props.repoSlug ?? detail?.repository.slug ?? "";
  const canRun = project ? canInProject(project, "ci:run") : false;

  const [selectedJobId, setSelectedJobId] = useState<string | undefined>(
    props.initialJobId,
  );
  const [expandedSteps, setExpandedSteps] = useState<Record<number, boolean>>(
    {},
  );

  const runKey = ["ci-run", projectId, repoSlug, props.runId];

  const runQuery = useQuery(
    {
      key: runKey,
      enabled: Boolean(projectId && repoSlug && props.runId),
      handler: () =>
        runApi.getCiRun({
          params: {
            projectId: projectId!,
            slug: repoSlug,
            runRef: props.runId,
          },
        }),
    },
    [projectId, repoSlug, props.runId],
  );

  const run = runQuery.data;
  const isMoving = run?.status === "queued" || run?.status === "running";

  // Poll run state via `runEvery` ONLY while the run is queued or running
  // (paused automatically on hidden tabs per lore/AGENTS.md).
  useAction(
    {
      runEvery: isMoving ? [2, "seconds"] : undefined,
      handler: async () => {
        if (!projectId || !repoSlug || !props.runId) return;
        queryClient.invalidate(runKey);
      },
    },
    [projectId, repoSlug, props.runId],
  );

  const jobs = run?.jobs ?? [];
  const effectiveJobId = selectedJobId ?? props.initialJobId;
  const activeJob: CiJob | undefined =
    jobs.find((j) => j.id === effectiveJobId) ??
    jobs.find((j) => j.status === "failed" || j.status === "timed_out") ??
    jobs.find((j) => j.status === "running") ??
    jobs[0];

  const logsKey = ["ci-job-logs", projectId, repoSlug, activeJob?.id];
  const activeJobMoving =
    activeJob?.status === "queued" || activeJob?.status === "running";

  const logsQuery = useQuery(
    {
      key: logsKey,
      enabled: Boolean(projectId && repoSlug && activeJob?.id),
      handler: () =>
        runApi.getCiJobLogs({
          params: {
            projectId: projectId!,
            slug: repoSlug,
            jobId: activeJob!.id,
          },
        }),
    },
    [projectId, repoSlug, activeJob?.id],
  );

  useAction(
    {
      runEvery: activeJobMoving ? [2, "seconds"] : undefined,
      handler: async () => {
        if (!projectId || !repoSlug || !activeJob?.id) return;
        queryClient.invalidate(logsKey);
      },
    },
    [projectId, repoSlug, activeJob?.id],
  );

  const cancelAction = useAction(
    {
      handler: async () => {
        if (!projectId || !repoSlug || !run) return;
        await runApi.cancelCiRun({
          params: { projectId, slug: repoSlug, runRef: run.id },
        });
        queryClient.invalidate(runKey);
        toast.success(tr("code.ci.run.cancelled"));
      },
    },
    [projectId, repoSlug, run?.id],
  );

  const rerunAction = useAction<[failedOnly: boolean], void>(
    {
      handler: async (_ctx, failedOnly) => {
        if (!projectId || !repoSlug || !run) return;
        const created = await runApi.rerunCiRun({
          params: { projectId, slug: repoSlug, runRef: run.id },
          body: { failedOnly },
        });
        toast.success(
          tr("code.ci.run.rerunStarted", {
            args: [String(created.runNumber)],
          }),
        );
        await router.push("projectSettingsPipelineRun", {
          params: { projectSlug, repoSlug, runId: created.id },
        });
      },
    },
    [projectId, repoSlug, projectSlug, run?.id],
  );

  if (!projectId || !repoSlug || !run) {
    return null;
  }

  const parsed = parseCiStepLogs(logsQuery.data?.stdout ?? "");
  const canRerunFailed =
    run.status === "failed" ||
    run.status === "cancelled" ||
    jobs.some(
      (j) =>
        j.status === "failed" ||
        j.status === "timed_out" ||
        j.status === "cancelled",
    );

  const toggleStep = (index: number, defaultOpen: boolean) => {
    setExpandedSteps((prev) => ({
      ...prev,
      [index]: !(prev[index] ?? defaultOpen),
    }));
  };

  return (
    <div className="flex flex-col gap-5" data-testid="code-ci-run">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b pb-4">
        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href={`/${projectSlug}/settings/pipelines/runs`}
              className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-xs"
            >
              <ArrowLeft className="size-3.5" />
              {tr("code.ci.run.backToList")}
            </Link>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <CiStatusBadge status={run.status} />
            <h2 className="text-lg font-semibold">
              #{run.runNumber} {run.pipelineName}
            </h2>
            <Badge variant="secondary">{run.event}</Badge>
            {run.parentJobId && (
              <Badge variant="outline">
                {tr("code.ci.runs.childOf", {
                  args: [run.parentJobId.slice(0, 8)],
                })}
              </Badge>
            )}
            {run.rerunOfRunId && (
              <Link
                href={`/${projectSlug}/settings/pipelines/runs/${repoSlug}/${run.rerunOfRunId}`}
                className="text-muted-foreground text-xs hover:underline"
              >
                {tr("code.ci.run.rerunOf")}
              </Link>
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
            <TimeAgo value={run.createdAt} />
          </div>
        </div>

        {canRun && (
          <div className="flex flex-wrap items-center gap-2">
            {isMoving && (
              <Button
                type="button"
                size="sm"
                variant="outlined"
                loading={cancelAction.loading}
                onClick={() => cancelAction.run()}
              >
                <Square className="mr-1.5 size-3.5" />
                {tr("code.ci.run.cancel")}
              </Button>
            )}
            {canRerunFailed && !isMoving && (
              <Button
                type="button"
                size="sm"
                variant="outlined"
                loading={rerunAction.loading}
                onClick={() => rerunAction.run(true)}
              >
                <RotateCcw className="mr-1.5 size-3.5" />
                {tr("code.ci.run.rerunFailed")}
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              variant="outlined"
              loading={rerunAction.loading}
              onClick={() => rerunAction.run(false)}
            >
              <RotateCcw className="mr-1.5 size-3.5" />
              {tr("code.ci.run.rerun")}
            </Button>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="flex flex-col gap-2 lg:col-span-4">
          <h3 className="text-muted-foreground text-xs font-semibold uppercase">
            {tr("code.ci.run.jobs")}
          </h3>
          {jobs.map((job) => {
            const isSelected = activeJob?.id === job.id;
            const durationMs =
              job.startedAt && job.endedAt
                ? Date.parse(job.endedAt) - Date.parse(job.startedAt)
                : null;
            return (
              <button
                key={job.id}
                type="button"
                onClick={() => {
                  setSelectedJobId(job.id);
                  setExpandedSteps({});
                }}
                className={cn(
                  "flex flex-col gap-1.5 rounded-md border p-3 text-left transition-colors",
                  isSelected
                    ? "border-primary bg-hover"
                    : "bg-card hover:bg-hover-weak",
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-sm font-medium">
                    {job.name || job.jobKey}
                  </span>
                  <CiStatusBadge status={job.status} />
                </div>
                <div className="text-muted-foreground flex flex-wrap items-center gap-2 text-xs">
                  {job.machineSlug && (
                    <span className="inline-flex items-center gap-1 font-mono">
                      <Server className="size-3" />
                      {job.machineSlug}
                    </span>
                  )}
                  <span>{formatCiDuration(durationMs)}</span>
                </div>
                {job.needs && job.needs.length > 0 && (
                  <div className="text-muted-foreground text-xs">
                    {tr("code.ci.run.needs", { args: [job.needs.join(", ")] })}
                  </div>
                )}
              </button>
            );
          })}
        </div>

        <div className="flex flex-col gap-3 lg:col-span-8">
          {activeJob ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-semibold">
                    {activeJob.name || activeJob.jobKey}
                  </h3>
                  <CiStatusBadge status={activeJob.status} />
                </div>
                {activeJob.machineSlug && (
                  <span className="text-muted-foreground font-mono text-xs">
                    {activeJob.machineSlug}
                  </span>
                )}
              </div>

              {parsed.steps.length === 0 ? (
                <pre className="bg-muted/40 max-h-[60vh] overflow-auto rounded-md border p-3 font-mono text-xs whitespace-pre-wrap">
                  {parsed.preamble.length > 0
                    ? parsed.preamble.join("\n")
                    : logsQuery.data?.stderr || tr("code.ci.run.noLogs")}
                </pre>
              ) : (
                <div className="flex flex-col gap-2">
                  {parsed.preamble.length > 0 && (
                    <pre className="bg-muted/30 overflow-auto rounded-md border p-3 font-mono text-xs whitespace-pre-wrap">
                      {parsed.preamble.join("\n")}
                    </pre>
                  )}
                  {parsed.steps.map((step) => {
                    const defaultOpen =
                      step.status === "failed" || step.status === "running";
                    const isOpen = expandedSteps[step.index] ?? defaultOpen;
                    return (
                      <div
                        key={step.index}
                        className="overflow-hidden rounded-md border"
                      >
                        <button
                          type="button"
                          onClick={() => toggleStep(step.index, defaultOpen)}
                          className="bg-muted/30 hover:bg-hover-weak flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs font-medium"
                        >
                          <span className="flex items-center gap-1.5">
                            {isOpen ? (
                              <ChevronDown className="size-3.5" />
                            ) : (
                              <ChevronRight className="size-3.5" />
                            )}
                            <span>{step.name}</span>
                          </span>
                          <span className="flex items-center gap-2">
                            <span className="text-muted-foreground font-mono">
                              {formatCiDuration(step.durationMs)}
                            </span>
                            <CiStatusBadge status={step.status} />
                          </span>
                        </button>
                        {isOpen && (
                          <pre className="bg-background max-h-[50vh] overflow-auto border-t p-3 font-mono text-xs whitespace-pre-wrap">
                            {step.lines.length > 0
                              ? step.lines.join("\n")
                              : tr("code.ci.run.emptyStep")}
                          </pre>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          ) : (
            <div className="text-muted-foreground rounded-md border border-dashed p-6 text-center text-sm">
              {tr("code.ci.run.noJobs")}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default CodeRepoCiRunPage;
