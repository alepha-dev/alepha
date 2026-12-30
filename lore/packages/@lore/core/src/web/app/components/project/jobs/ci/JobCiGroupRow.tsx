import { cn } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { X } from "lucide-react";
import { useState } from "react";

import {
  type JobCiGroup,
  JobCiRuns,
} from "../../../../../../api/schemas/JobCiRuns.ts";
import type { JobCiProvider } from "../../../../../../api/schemas/jobCiRunSchema.ts";
import type { JobCiState } from "../../../../../../api/schemas/jobCiStepSchema.ts";
import JobRunMark from "../../../shared/live/JobRunMark.tsx";
import JobCiLink from "./JobCiLink.tsx";
import JobCiSteps from "./JobCiSteps.tsx";
import JobCiTime from "./JobCiTime.tsx";

export interface JobCiGroupRowProps {
  projectId: number;
  ci: JobCiProvider;
  group: JobCiGroup;
}

const PIP: Record<JobCiState, string> = {
  passed: "bg-success",
  failed: "bg-danger",
  running: "bg-primary animate-pulse motion-reduce:animate-none",
  pending: "bg-muted-foreground/20",
  skipped: "bg-muted-foreground/40",
};

/**
 * A job of a run that has several, or the jobs of one matrix: how it stands,
 * and where it failed. It opens on its steps, a matrix on its jobs.
 */
const JobCiGroupRow = (props: JobCiGroupRowProps) => {
  const { tr } = useI18n();
  const { group } = props;
  const [only] = group.jobs;
  const many = group.jobs.length > 1;
  const live = group.state === "running";
  const failed = group.jobs.filter((job) => job.state === "failed");
  // Lore holds the log: a failed job opens on it. Another CI's is a link.
  const opens = !many && failed.length > 0 && props.ci === "lore";
  const [chosen, setOpen] = useState<boolean | undefined>(undefined);
  const canOpen = many || Boolean(only?.steps.length);
  const open = canOpen && (chosen ?? opens);
  const time = JobCiRuns.times(group.jobs);

  return (
    <li data-testid="job-ci-job" data-state={group.state}>
      <button
        type="button"
        disabled={!canOpen}
        aria-expanded={canOpen ? open : undefined}
        onClick={() => setOpen(!open)}
        className={cn(
          "flex w-full items-center gap-2 px-2.5 py-1 text-left",
          canOpen && "hover:bg-hover-weak",
          live && "bg-primary/5",
          failed.length > 0 && "bg-danger/10",
        )}
      >
        <JobRunMark state={group.state} />
        <span
          title={group.name}
          className={cn(
            "max-w-[60%] min-w-0 shrink-0 truncate max-sm:max-w-none max-sm:shrink",
            live || failed.length > 0
              ? "text-foreground font-medium"
              : group.state === "passed"
                ? "text-foreground/80"
                : "text-muted-foreground",
          )}
        >
          {group.name}
        </span>
        {many ? (
          <span className="flex min-w-0 shrink flex-wrap gap-0.5">
            {group.jobs.map((job) => (
              <span
                key={job.id}
                title={job.name}
                className={cn("h-2 w-2.5 rounded-[2px]", PIP[job.state])}
              />
            ))}
          </span>
        ) : (
          live &&
          only && (
            <span className="text-muted-foreground min-w-0 truncate max-sm:hidden">
              {JobCiRuns.at(only)?.name}
            </span>
          )
        )}
        <span className="flex-1" />
        {many && live && (
          <span className="text-muted-foreground shrink-0 font-mono text-[11px] tabular-nums">
            {group.jobs.filter((job) => job.state === "passed").length} /{" "}
            {group.jobs.length}
          </span>
        )}
        <JobCiTime state={group.state} {...time} />
      </button>
      {!opens &&
        failed.map((job) => {
          const at = JobCiRuns.at(job);
          return (
            <div
              key={job.id}
              data-testid="job-ci-failed-at"
              className="bg-danger/10 flex items-center gap-2 py-1 ps-[29px] pe-2.5"
            >
              <X
                aria-hidden="true"
                className="text-danger-text size-3.5 shrink-0"
              />
              <span className="min-w-0 truncate">
                {many && (
                  <span className="text-muted-foreground">
                    {job.name.slice(group.name.length + 1)}
                    {at && " › "}
                  </span>
                )}
                {at?.name ?? (!many && tr("jobs.ci.status.failed"))}
              </span>
              <span className="flex-1" />
              {job.url && (
                <JobCiLink href={job.url} label={tr("jobs.ci.log")} />
              )}
              {at && (
                <JobCiTime
                  state={at.state}
                  startedAt={at.startedAt}
                  ms={at.ms}
                />
              )}
            </div>
          );
        })}
      {open && (
        <ol className="border-border ms-[17px] border-s ps-1.5">
          {many
            ? group.jobs.map((job) => (
                <JobCiGroupRow
                  key={job.id}
                  projectId={props.projectId}
                  ci={props.ci}
                  group={{ name: job.name, state: job.state, jobs: [job] }}
                />
              ))
            : only && (
                <JobCiSteps
                  projectId={props.projectId}
                  ci={props.ci}
                  job={only}
                />
              )}
        </ol>
      )}
    </li>
  );
};

export default JobCiGroupRow;
