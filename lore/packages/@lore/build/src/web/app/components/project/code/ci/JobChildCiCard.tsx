import { cn } from "@alepha/ui";
import { DateTimeProvider } from "alepha/datetime";
import {
  useAction,
  useClient,
  useInject,
  useQuery,
  useQueryClient,
} from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import { ChevronDown, ChevronRight, ExternalLink, Play } from "lucide-react";
import { useEffect, useState } from "react";

import type { CiRunController } from "../../../../../../api/controllers/CiRunController.ts";
import type { CiChildRun } from "../../../../../../api/schemas/ciChildRunSchema.ts";
import type { CiJob } from "../../../../../../api/schemas/ciJobSchema.ts";
import { formatCiDuration } from "./ciLogParser.ts";
import { CiStatusBadge } from "./CiStatusBadge.tsx";
import CiStepLogsViewer from "./CiStepLogsViewer.tsx";

export interface JobChildCiCardProps {
  projectId: number;
  projectSlug: string;
  run: CiChildRun;
}

/**
 * Expandable inline child `kind: "ci"` step card rendered inside a `Job` Agent
 * Session (#E236, #Q5599): pipeline name, run `#<runNumber>`, status badge,
 * duration, deep link to `Code > CI > Run`, and live-streaming collapsible
 * per-step logs reusing `@lore/build`'s `CiStepLogsViewer`.
 */
const JobChildCiCard = (props: JobChildCiCardProps) => {
  const { tr } = useI18n();
  const dateTime = useInject(DateTimeProvider);
  const runApi = useClient<CiRunController>();
  const queryClient = useQueryClient();

  const run = props.run;
  const isMoving = run.status === "queued" || run.status === "running";
  const [expanded, setExpanded] = useState(false);
  const [selectedJobId, setSelectedJobId] = useState<string | undefined>();
  const [nowMs, setNowMs] = useState(() => dateTime.nowMillis());

  useEffect(() => {
    if (!isMoving || !run.startedAt) return;
    const timer = dateTime.createInterval(
      () => {
        setNowMs(dateTime.nowMillis());
      },
      [1, "seconds"],
      true,
    );
    return () => dateTime.clearInterval(timer);
  }, [isMoving, run.startedAt, dateTime]);

  const jobs = run.jobs ?? [];
  const activeJob: CiJob | undefined =
    jobs.find((j) => j.id === selectedJobId) ??
    jobs.find((j) => j.status === "failed" || j.status === "timed_out") ??
    jobs.find((j) => j.status === "running") ??
    jobs[0];

  const activeJobMoving =
    activeJob?.status === "queued" || activeJob?.status === "running";
  const logsKey = ["ci-job-logs", props.projectId, run.repoSlug, activeJob?.id];

  const logsQuery = useQuery(
    {
      key: logsKey,
      enabled: Boolean(
        expanded && props.projectId && run.repoSlug && activeJob?.id,
      ),
      handler: () =>
        runApi.getCiJobLogs({
          params: {
            projectId: props.projectId,
            slug: run.repoSlug,
            jobId: activeJob!.id,
          },
        }),
    },
    [expanded, props.projectId, run.repoSlug, activeJob?.id],
  );

  useAction(
    {
      runEvery: expanded && activeJobMoving ? [2, "seconds"] : undefined,
      handler: async () => {
        if (!props.projectId || !run.repoSlug || !activeJob?.id) return;
        queryClient.invalidate(logsKey);
      },
    },
    [expanded, activeJobMoving, props.projectId, run.repoSlug, activeJob?.id],
  );

  const startedMs = run.startedAt ? Date.parse(run.startedAt) : Number.NaN;
  const endedMs = run.endedAt ? Date.parse(run.endedAt) : Number.NaN;
  const durationMs = Number.isFinite(startedMs)
    ? Number.isFinite(endedMs)
      ? endedMs - startedMs
      : isMoving
        ? Math.max(0, nowMs - startedMs)
        : null
    : null;

  const runHref = `/${props.projectSlug}/code/${run.repoSlug}/ci/runs/${run.id}`;

  return (
    <div
      data-testid="job-child-ci-card"
      data-run-id={run.id}
      className="border-border bg-card text-foreground overflow-hidden rounded-lg border text-xs shadow-2xs"
    >
      <div className="flex items-center gap-2 px-2.5 py-2">
        <button
          type="button"
          data-testid="job-child-ci-toggle"
          aria-expanded={expanded}
          aria-label={
            expanded ? tr("code.ci.card.collapse") : tr("code.ci.card.expand")
          }
          onClick={() => setExpanded((open) => !open)}
          className="hover:text-foreground flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          {expanded ? (
            <ChevronDown className="text-muted-foreground size-3.5 shrink-0" />
          ) : (
            <ChevronRight className="text-muted-foreground size-3.5 shrink-0" />
          )}
          <Play className="text-muted-foreground size-3 shrink-0" />
          <span className="truncate font-medium">{run.pipelineName}</span>
          <span className="text-muted-foreground shrink-0 font-mono">
            #{run.runNumber}
          </span>
          <CiStatusBadge status={run.status} />
          {durationMs !== null && (
            <span
              data-testid="job-child-ci-duration"
              className="text-muted-foreground ms-auto shrink-0 font-mono text-[11px]"
            >
              {formatCiDuration(durationMs)}
            </span>
          )}
        </button>

        <Link
          href={runHref}
          data-testid="job-child-ci-link"
          title={tr("code.ci.card.openRun")}
          className="text-muted-foreground hover:text-foreground inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[11px] hover:underline"
        >
          <span>{tr("code.ci.card.openRun")}</span>
          <ExternalLink className="size-3" />
        </Link>
      </div>

      {expanded && (
        <div
          data-testid="job-child-ci-body"
          className="border-border bg-muted/15 flex flex-col gap-2 border-t p-2.5"
        >
          {jobs.length > 1 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {jobs.map((job) => {
                const selected = activeJob?.id === job.id;
                return (
                  <button
                    key={job.id}
                    type="button"
                    data-testid="job-child-ci-job-tab"
                    onClick={() => setSelectedJobId(job.id)}
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors",
                      selected
                        ? "border-primary bg-hover text-foreground"
                        : "border-border bg-background text-muted-foreground hover:bg-hover-weak",
                    )}
                  >
                    <span>{job.name || job.jobKey}</span>
                    <CiStatusBadge status={job.status} />
                  </button>
                );
              })}
            </div>
          )}

          {activeJob ? (
            logsQuery.loading && !logsQuery.data ? (
              <div className="text-muted-foreground px-1 py-2 text-xs">
                {tr("code.ci.card.loadingLogs")}
              </div>
            ) : (
              <CiStepLogsViewer
                compact
                stdout={logsQuery.data?.stdout ?? ""}
                stderr={logsQuery.data?.stderr}
                resetKey={activeJob.id}
              />
            )
          ) : (
            <div className="text-muted-foreground px-1 py-2 text-xs">
              {tr("code.ci.run.noJobs")}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default JobChildCiCard;
