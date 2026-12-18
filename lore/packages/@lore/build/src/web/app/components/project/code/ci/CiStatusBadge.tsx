import { Badge } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import {
  Ban,
  CheckCircle2,
  Clock,
  Loader2,
  SkipForward,
  TimerOff,
  XCircle,
} from "lucide-react";

import type {
  CiJobStatus,
  CiRunStatus,
} from "../../../../../../api/schemas/ciRunValues.ts";

export interface CiStatusBadgeProps {
  status: CiRunStatus | CiJobStatus;
}

/**
 * Status badge for Lore CI runs and jobs (#E231, #Q5508).
 */
export const CiStatusBadge = (props: CiStatusBadgeProps) => {
  const { tr } = useI18n();
  const status = props.status;

  if (status === "succeeded") {
    return (
      <Badge
        variant="outline"
        className="gap-1 border-green-500/40 bg-green-500/10 text-green-700 dark:text-green-400"
      >
        <CheckCircle2 className="size-3" />
        {tr("code.ci.status.succeeded")}
      </Badge>
    );
  }
  if (status === "failed") {
    return (
      <Badge
        variant="outline"
        className="gap-1 border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-400"
      >
        <XCircle className="size-3" />
        {tr("code.ci.status.failed")}
      </Badge>
    );
  }
  if (status === "timed_out") {
    return (
      <Badge
        variant="outline"
        className="gap-1 border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-400"
      >
        <TimerOff className="size-3" />
        {tr("code.ci.status.timedOut")}
      </Badge>
    );
  }
  if (status === "running") {
    return (
      <Badge
        variant="outline"
        className="gap-1 border-blue-500/40 bg-blue-500/10 text-blue-700 dark:text-blue-400"
      >
        <Loader2 className="size-3 animate-spin" />
        {tr("code.ci.status.running")}
      </Badge>
    );
  }
  if (status === "cancelled") {
    return (
      <Badge variant="outline" className="text-muted-foreground gap-1">
        <Ban className="size-3" />
        {tr("code.ci.status.cancelled")}
      </Badge>
    );
  }
  if (status === "skipped") {
    return (
      <Badge variant="outline" className="text-muted-foreground gap-1">
        <SkipForward className="size-3" />
        {tr("code.ci.status.skipped")}
      </Badge>
    );
  }

  return (
    <Badge
      variant="outline"
      className="gap-1 border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400"
    >
      <Clock className="size-3" />
      {tr("code.ci.status.queued")}
    </Badge>
  );
};
