import { Badge, cn } from "@alepha/ui/view";
import type { HostJobResource } from "@lore/core/schemas";
import { Clock, MessageCircleQuestion } from "lucide-react";

import { JOB_STATUS_ICON } from "../web/app/components/host-jobs/jobStatusIcon.ts";

export interface JobCardStatusProps {
  job: Pick<HostJobResource, "status" | "waiting" | "awaitsMachine">;
}

/**
 * The job's status, as `JobStatusBadge` shows it in the app, whose words
 * come from a catalog a view does not have. Waiting, on a person or on its
 * machine, comes before a status that says it runs or has ended.
 */
const JobCardStatus = (props: JobCardStatusProps) => {
  const { status, waiting, awaitsMachine } = props.job;
  if (waiting) {
    return (
      <Badge variant="tint" tone="warning">
        <MessageCircleQuestion aria-hidden="true" />
        waiting on a person
      </Badge>
    );
  }
  if (awaitsMachine) {
    return (
      <Badge variant="tint" tone="neutral">
        <Clock aria-hidden="true" />
        waiting for its machine
      </Badge>
    );
  }
  const glyph = JOB_STATUS_ICON[status];
  const Icon = glyph.icon;
  return (
    <Badge variant="tint" tone={glyph.tone}>
      <Icon className={cn(glyph.className)} aria-hidden="true" />
      {status}
    </Badge>
  );
};

export default JobCardStatus;
