import { Badge } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";

import type { RequirementStatus } from "../../../../api/schemas/requirementStatusSchema.ts";
import {
  REQUIREMENT_STATUS_ICONS,
  REQUIREMENT_STATUS_LABEL_KEYS,
  REQUIREMENT_STATUS_TONE,
} from "./requirementLabels.ts";

export interface RequirementStatusBadgeProps {
  status: RequirementStatus;
  /**
   * How many requirements it stands for, drawn before the label: "19
   * failing", on a group's header.
   */
  count?: number;
}

/**
 * A requirement's computed status (#E153): a glyph and a tone, as an epic's
 * status chip.
 */
const RequirementStatusBadge = (props: RequirementStatusBadgeProps) => {
  const { tr } = useI18n();
  const Icon = REQUIREMENT_STATUS_ICONS[props.status];
  const label = tr(REQUIREMENT_STATUS_LABEL_KEYS[props.status]);
  return (
    <Badge variant="tint" tone={REQUIREMENT_STATUS_TONE[props.status]}>
      <Icon className="size-3" />
      {props.count === undefined
        ? label
        : `${props.count} ${label.toLowerCase()}`}
    </Badge>
  );
};

export default RequirementStatusBadge;
