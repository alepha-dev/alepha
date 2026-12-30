import { cn } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import {
  ArrowRight,
  Ban,
  ChevronDown,
  ChevronRight,
  Workflow,
} from "lucide-react";
import { useState } from "react";

import { JobCiRuns } from "../../../../../../api/schemas/JobCiRuns.ts";
import type { JobCiRun } from "../../../../../../api/schemas/jobCiRunSchema.ts";
import { LiveFormat } from "../../../../services/LiveFormat.ts";
import JobRunMark from "../../../shared/live/JobRunMark.tsx";
import LiveElapsed from "../../../shared/live/LiveElapsed.tsx";
import JobCiBar from "./JobCiBar.tsx";
import JobCiGroups from "./JobCiGroups.tsx";
import JobCiLeft from "./JobCiLeft.tsx";
import JobCiLink from "./JobCiLink.tsx";
import JobCiStatus from "./JobCiStatus.tsx";
import JobCiSteps from "./JobCiSteps.tsx";

export interface JobCiCardProps {
  projectId: number;
  projectSlug: string;
  run: JobCiRun;
}

/**
 * A CI run an agent job started (#E266), the same card for Lore CI and
 * GitHub: open while it runs and when it failed, one line otherwise.
 */
const JobCiCard = (props: JobCiCardProps) => {
  const { tr } = useI18n();
  const { run } = props;
  const waits = JobCiRuns.waits(run);
  const over = JobCiRuns.over(run);
  const failed = run.status === "failed" || run.status === "timed_out";
  const [chosen, setOpen] = useState<boolean | undefined>(undefined);
  const canOpen = !waits && run.jobs.length > 0;
  const open = canOpen && (chosen ?? (run.status === "running" || failed));
  const [only] = run.jobs;
  const Chevron = open ? ChevronDown : ChevronRight;
  const Icon = run.status === "cancelled" ? Ban : Workflow;
  const took =
    run.startedAt && run.endedAt
      ? Date.parse(run.endedAt) - Date.parse(run.startedAt)
      : undefined;

  return (
    <div
      data-testid="job-ci-card"
      data-ci={run.ci}
      data-status={run.status}
      className="bg-card border-border overflow-hidden rounded-lg border text-xs"
    >
      <div
        className={cn(
          "flex items-center gap-2 pe-2.5",
          failed && "bg-danger/10",
        )}
      >
        <button
          type="button"
          data-testid="job-ci-toggle"
          aria-expanded={canOpen ? open : undefined}
          disabled={!canOpen}
          onClick={() => setOpen(!open)}
          className="flex min-w-0 flex-1 items-center gap-2 py-2 ps-2.5 text-left"
        >
          {canOpen ? (
            <Chevron
              aria-hidden="true"
              className="text-muted-foreground size-3.5 shrink-0"
            />
          ) : (
            !over && <JobRunMark state="running" />
          )}
          <Icon
            aria-hidden="true"
            className={cn(
              "size-3.5 shrink-0",
              failed
                ? "text-danger-text"
                : run.status === "passed"
                  ? "text-success-text"
                  : "text-muted-foreground",
            )}
          />
          <span title={run.name} className="truncate font-medium">
            {run.name}
          </span>
          <span className="text-muted-foreground min-w-0 truncate font-mono text-[11px] max-sm:hidden">
            {[run.ref, ...(run.inputs ?? [])].join(" · ")}
          </span>
          <span className="flex-1" />
          <span
            data-testid="job-ci-status"
            className="text-muted-foreground min-w-0 shrink truncate"
          >
            <JobCiStatus run={run} />
          </span>
          {over ? (
            took !== undefined && (
              <span className="text-muted-foreground shrink-0 font-mono text-[11px] tabular-nums">
                {LiveFormat.elapsed(took)}
              </span>
            )
          ) : (
            <LiveElapsed since={run.startedAt ?? run.requestedAt} />
          )}
          <JobCiLeft run={run} />
        </button>
        {run.ci === "lore" ? (
          <Link
            data-testid="job-ci-link"
            href={`/${props.projectSlug}/settings/pipelines/runs/${run.id}`}
            className="text-link inline-flex shrink-0 items-center gap-0.5 rounded text-[11px] underline-offset-2 hover:underline"
          >
            {tr("jobs.ci.run", { args: [String(run.number ?? "")] })}
            <ArrowRight aria-hidden="true" className="size-3" />
          </Link>
        ) : (
          run.url && <JobCiLink href={run.url} label="GitHub" />
        )}
      </div>
      {open && (
        <>
          <div className="px-2.5 pt-px pb-2">
            <JobCiBar run={run} />
          </div>
          <ol className="border-border border-t py-1">
            {only && run.jobs.length === 1 ? (
              <JobCiSteps projectId={props.projectId} ci={run.ci} job={only} />
            ) : (
              <JobCiGroups projectId={props.projectId} run={run} />
            )}
          </ol>
        </>
      )}
    </div>
  );
};

export default JobCiCard;
