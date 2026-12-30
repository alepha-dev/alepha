import { cn } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { ChevronRight } from "lucide-react";
import { useState } from "react";

import type { JobCiStep } from "../../../../../../api/schemas/jobCiStepSchema.ts";
import JobRunMark from "../../../shared/live/JobRunMark.tsx";
import JobCiLink from "./JobCiLink.tsx";
import JobCiLog from "./JobCiLog.tsx";
import type { JobCiPlace } from "./JobCiPlace.ts";
import JobCiTime from "./JobCiTime.tsx";

export interface JobCiStepRowProps {
  /**
   * A step, or one task of a step.
   */
  step: JobCiStep;
  place: JobCiPlace;
  /**
   * The job's page, where its log is when Lore does not hold it.
   */
  url?: string;
}

/**
 * One step of a CI job. It opens on its tasks or its log, which a live step
 * and a failed one show by themselves.
 */
const JobCiStepRow = (props: JobCiStepRowProps) => {
  const { tr } = useI18n();
  const { step, place } = props;
  const live = step.state === "running";
  const failed = step.state === "failed";
  const tasks = step.tasks ?? [];
  const canOpen =
    step.state !== "pending" &&
    step.state !== "skipped" &&
    (tasks.length > 0 || step.log === true || Boolean(step.lines?.length));
  const [chosen, setOpen] = useState<boolean | undefined>(undefined);
  const open = canOpen && (chosen ?? (live || failed));

  const look = cn(
    "flex w-full items-center gap-2 px-2.5 py-1 text-left",
    live && "bg-primary/5",
    failed && "bg-danger/10",
  );
  const row = (
    <>
      <JobRunMark state={step.state} />
      <span
        title={step.name}
        className={cn(
          "min-w-0 truncate",
          live || failed
            ? "text-foreground font-medium"
            : step.state === "passed"
              ? "text-foreground/80"
              : "text-muted-foreground",
        )}
      >
        {step.name}
      </span>
      {canOpen && (
        <ChevronRight
          aria-hidden="true"
          className={cn(
            "text-muted-foreground size-3 shrink-0 transition-transform",
            open && "rotate-90",
          )}
        />
      )}
      <span className="flex-1" />
      {failed && !canOpen && props.url && (
        <JobCiLink href={props.url} label={tr("jobs.ci.log")} />
      )}
      <JobCiTime state={step.state} startedAt={step.startedAt} ms={step.ms} />
    </>
  );

  return (
    <li data-testid="job-ci-step" data-state={step.state}>
      {canOpen ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className={cn(look, "hover:bg-hover-weak")}
        >
          {row}
        </button>
      ) : (
        <div className={look}>{row}</div>
      )}
      {open &&
        (tasks.length > 0 ? (
          <ol className="border-border ms-[17px] border-s ps-1.5">
            {tasks.map((task, index) => (
              <JobCiStepRow
                // A task's place is its identity: two may share a name.
                key={index}
                step={task}
                place={{ ...place, task: index }}
                url={props.url}
              />
            ))}
          </ol>
        ) : (
          <JobCiLog place={place} lines={step.lines} failed={failed} />
        ))}
    </li>
  );
};

export default JobCiStepRow;
