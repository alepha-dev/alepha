import { cn } from "@alepha/ui";
import { useClient, useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";

import type { JobCiRunController } from "../../../../../../api/controllers/JobCiRunController.ts";
import type { JobCiPlace } from "./JobCiPlace.ts";

export interface JobCiLogProps {
  place: JobCiPlace;
  /**
   * The lines that came with the run: a live step's last ones, a failed
   * one's. Without them the log is read.
   */
  lines?: string[];
  failed: boolean;
}

/**
 * What a step of a Lore CI job printed, its last lines.
 */
const JobCiLog = (props: JobCiLogProps) => {
  const { tr } = useI18n();
  const api = useClient<JobCiRunController>();
  const { place } = props;
  const query = useQuery(
    {
      key: [
        "job-ci-step-log",
        place.projectId,
        place.ciJobId,
        place.step,
        place.task ?? "",
      ],
      enabled: props.lines === undefined,
      // It ended: what it printed does not change.
      staleTime: [10, "minutes"],
      handler: () =>
        api.getJobCiStepLog({
          params: { projectId: place.projectId },
          query: {
            ci: place.ci,
            ciJobId: place.ciJobId,
            step: place.step,
            ...(place.task !== undefined ? { task: place.task } : {}),
          },
        }),
    },
    [place.projectId, place.ciJobId, place.step, place.task],
  );
  const lines = props.lines ?? query.data?.lines;
  const said = lines?.length
    ? lines
    : lines
      ? [tr("jobs.ci.log.empty")]
      : query.error
        ? [tr("jobs.ci.log.failed")]
        : undefined;
  if (!said) return null;

  return (
    <div
      data-testid="job-ci-log"
      className={cn(
        "max-h-40 overflow-auto px-2.5 py-1.5 ps-[34px] font-mono text-[11px] leading-relaxed",
        props.failed ? "bg-danger/10" : "bg-background/60",
      )}
    >
      {said.map((line, index) => (
        <div
          // Lines of a tail have no identity but their place.
          key={index}
          className={cn(
            "wrap-break-word whitespace-pre-wrap",
            props.failed && /^(?:E |error\b)/i.test(line)
              ? "text-danger-text"
              : index === said.length - 1
                ? "text-foreground/90"
                : "text-muted-foreground",
          )}
        >
          {line}
        </div>
      ))}
    </div>
  );
};

export default JobCiLog;
