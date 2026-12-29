import { Badge } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { Clock } from "lucide-react";

/**
 * A job sent to a machine that has not picked it up (#Q6536), an offline one
 * most often: it waits, whatever its `running` status says.
 */
const JobAwaitsMachineBadge = () => {
  const { tr } = useI18n();
  return (
    <Badge
      variant="tint"
      tone="neutral"
      className="gap-1"
      data-testid="job-status"
      data-status="awaits-machine"
      data-tone="neutral"
    >
      <Clock className="size-3 shrink-0" aria-hidden="true" />
      {tr("jobs.status.awaitsMachine")}
    </Badge>
  );
};

export default JobAwaitsMachineBadge;
