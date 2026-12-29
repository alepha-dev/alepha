import { cn } from "@alepha/ui";
import {
  type TraceRunCheck,
  type TraceRunFailure,
  TraceStepCards,
} from "@lore/core/schemas";
import { useI18n } from "alepha/react/i18n";
import { ChevronDown, ChevronRight, ListChecks } from "lucide-react";
import { useState } from "react";

import LiveElapsed from "../live/LiveElapsed.tsx";
import { LiveFormat } from "../live/LiveFormat.ts";
import JobCheckBar from "./JobCheckBar.tsx";
import JobCheckLeft from "./JobCheckLeft.tsx";
import JobCheckRow from "./JobCheckRow.tsx";
import { JobRunView } from "./JobRunView.ts";

export interface JobCheckCardProps {
  check: TraceRunCheck;
  /**
   * What the job typed, or the check's folder when its command runs several.
   */
  label: string;
  fileHref?: (failure: TraceRunFailure) => string | undefined;
}

/**
 * A check a job runs (`alepha verify`), step by step as it goes (#E265,
 * #Q6543): open while it runs and when it failed, one line once it passed.
 */
const JobCheckCard = (props: JobCheckCardProps) => {
  const { tr } = useI18n();
  const { check } = props;
  const live = check.state === "running";
  const failed = check.state === "failed";
  const [chosen, setOpen] = useState<boolean | undefined>(undefined);
  const open = chosen ?? check.state !== "passed";
  const done = check.steps.filter((it) => it.state === "passed").length;
  const broken = check.steps.find((it) => it.state === "failed");
  const Chevron = open ? ChevronDown : ChevronRight;

  return (
    <div
      data-testid="job-check-card"
      data-state={check.state}
      className="bg-card border-border overflow-hidden rounded-lg border text-xs"
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className={cn(
          "flex w-full items-center gap-2 px-2.5 py-2 text-left",
          failed && "bg-danger/10",
        )}
      >
        <Chevron
          aria-hidden="true"
          className="text-muted-foreground size-3.5 shrink-0"
        />
        <ListChecks
          aria-hidden="true"
          className={cn(
            "size-3.5 shrink-0",
            failed
              ? "text-danger-text"
              : check.state === "passed"
                ? "text-success-text"
                : "text-muted-foreground",
          )}
        />
        <span className="shrink-0 font-medium">
          {TraceStepCards.isVerifyCommand(check.command)
            ? tr("assistant.card.check.verify")
            : check.command}
        </span>
        <span
          title={props.label}
          className="text-muted-foreground min-w-0 truncate font-mono text-[11px]"
        >
          {props.label}
        </span>
        <span
          data-testid="job-check-status"
          className={cn(
            "ms-auto shrink-0",
            failed
              ? "text-danger-text"
              : check.state === "passed"
                ? "text-success-text"
                : "text-muted-foreground",
          )}
        >
          {failed
            ? broken
              ? tr("assistant.card.check.failedOn", {
                  args: [JobRunView.stepName(broken.name)],
                })
              : tr("assistant.card.check.failed")
            : check.state === "passed"
              ? tr("assistant.card.check.passed")
              : live
                ? tr("assistant.card.check.steps", {
                    args: [String(done), String(check.steps.length)],
                  })
                : tr("assistant.card.check.stopped")}
        </span>
        {live ? (
          <LiveElapsed since={check.startedAt} />
        ) : (
          check.ms !== undefined && (
            <span className="text-muted-foreground shrink-0 font-mono text-[11px] tabular-nums">
              {LiveFormat.elapsed(check.ms)}
            </span>
          )
        )}
        {live && <JobCheckLeft check={check} />}
      </button>
      {open && (
        <>
          <div className="px-2.5 pt-px pb-2">
            <JobCheckBar check={check} />
          </div>
          <ol className="border-border border-t py-1">
            {check.steps.map((step, index) => (
              <JobCheckRow
                // A step's place is its identity: two may share a name.
                key={index}
                step={step}
                live={live}
                fileHref={props.fileHref}
              />
            ))}
          </ol>
        </>
      )}
    </div>
  );
};

export default JobCheckCard;
