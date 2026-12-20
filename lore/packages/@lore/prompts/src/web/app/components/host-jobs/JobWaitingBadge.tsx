import { Badge, cn } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { MessageCircleQuestion } from "lucide-react";

export interface JobWaitingBadgeProps {
  className?: string;
}

/**
 * A job whose session waits on a question it asked (#E245, #Q5764): its
 * run ended, and the member's answer resumes it.
 */
const JobWaitingBadge = (props: JobWaitingBadgeProps) => {
  const { tr } = useI18n();
  return (
    <Badge
      variant="tint"
      tone="warning"
      className={cn("gap-1", props.className)}
      data-testid="job-status"
      data-status="waiting"
      data-tone="warning"
    >
      <MessageCircleQuestion className="size-3 shrink-0" aria-hidden="true" />
      {tr("jobs.status.waiting")}
    </Badge>
  );
};

export default JobWaitingBadge;
