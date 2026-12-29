import { Badge, Tooltip, TooltipContent, TooltipTrigger } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { Clock } from "lucide-react";

import type { UseCaseRunState } from "../../../../api/schemas/useCaseRunStateSchema.ts";
import {
  RUN_STATE_ICONS,
  RUN_STATE_LABEL_KEYS,
  RUN_STATE_TONE,
} from "./useCaseLabels.ts";

export interface RunStateBadgeProps {
  state: UseCaseRunState;
  stale?: boolean;
}

/**
 * A use case's last result (#E153): Passed, Failed, In development (a
 * failure while a covering quest is open) or Never run, and Stale beside it.
 * A glyph and a tone each, as a quest's status chip. Stale says on hover why
 * the result is, and what clears it (#Q6525).
 */
const RunStateBadge = (props: RunStateBadgeProps) => {
  const { tr } = useI18n();
  const Icon = RUN_STATE_ICONS[props.state];
  return (
    <span className="flex flex-wrap gap-1">
      <Badge variant="tint" tone={RUN_STATE_TONE[props.state]}>
        <Icon className="size-3" />
        {tr(RUN_STATE_LABEL_KEYS[props.state])}
      </Badge>
      {props.stale ? (
        <Tooltip>
          <TooltipTrigger render={<Badge variant="tint" tone="warning" />}>
            <Clock className="size-3" />
            {tr("requirements.run.stale")}
          </TooltipTrigger>
          <TooltipContent>{tr("requirements.run.staleHint")}</TooltipContent>
        </Tooltip>
      ) : null}
    </span>
  );
};

export default RunStateBadge;
