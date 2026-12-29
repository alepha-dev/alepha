import { Badge, cn } from "@alepha/ui";
import type { HostJobResource } from "@lore/core/schemas";

import JobAwaitsMachineBadge from "./JobAwaitsMachineBadge.tsx";
import { JOB_STATUS_ICON } from "./jobStatusIcon.ts";
import JobWaitingBadge from "./JobWaitingBadge.tsx";

export interface JobStatusBadgeProps {
  status: HostJobResource["status"];
  /**
   * The job's session waits on a question it asked (#Q5764): shown as
   * waiting, not as its ended run's status.
   */
  waiting?: boolean;
  /**
   * Its machine has not picked it up (#Q6536): shown as waiting for it, not
   * as running.
   */
  awaitsMachine?: boolean;
}

/**
 * A job's status as a tinted chip in its status's hue (#Q4306): queued and
 * cancelled neutral, running amber, succeeded green, failed and timed out
 * red, the colours its glyph has on the rail (`JOB_STATUS_ICON`, #Q4207),
 * so a long list of jobs reads at a glance. A spinner while the job runs.
 */
const JobStatusBadge = (props: JobStatusBadgeProps) => {
  if (props.waiting) return <JobWaitingBadge />;
  if (props.awaitsMachine) return <JobAwaitsMachineBadge />;
  const glyph = JOB_STATUS_ICON[props.status];
  const Icon = glyph.icon;
  return (
    <Badge
      variant="tint"
      tone={glyph.tone}
      className="gap-1"
      data-testid="job-status"
      data-status={props.status}
      data-tone={glyph.tone}
    >
      <Icon
        className={cn(
          "size-3 shrink-0",
          glyph.className,
          props.status === "running" && "motion-safe:animate-spin",
        )}
        aria-hidden="true"
      />
      {props.status}
    </Badge>
  );
};

export default JobStatusBadge;
