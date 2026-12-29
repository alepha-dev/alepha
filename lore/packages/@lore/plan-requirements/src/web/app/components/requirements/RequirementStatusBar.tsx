import { useI18n } from "alepha/react/i18n";

import { REQUIREMENT_STATUSES } from "../../../../api/requirementOrder.ts";
import type { RequirementStatusCounts } from "../../../../api/schemas/requirementOverviewSchema.ts";
import type { RequirementStatus } from "../../../../api/schemas/requirementStatusSchema.ts";
import { REQUIREMENT_STATUS_LABEL_KEYS } from "./requirementLabels.ts";

export interface RequirementStatusBarProps {
  counts: RequirementStatusCounts;
}

/**
 * How a group's requirements split over the statuses (#E264): one bar, a
 * segment per status, each naming itself and its count.
 */
const RequirementStatusBar = (props: RequirementStatusBarProps) => {
  const { tr } = useI18n();
  const parts = REQUIREMENT_STATUSES.filter(
    (status) => props.counts[status] > 0,
  ).map((status) => ({
    status,
    count: props.counts[status],
    label: `${tr(REQUIREMENT_STATUS_LABEL_KEYS[status])} ${props.counts[status]}`,
  }));
  return (
    <span
      role="img"
      aria-label={parts.map((it) => it.label).join(", ")}
      className="me-2 flex h-1.5 gap-px overflow-hidden rounded-full"
    >
      {parts.map((it) => (
        <span
          key={it.status}
          title={it.label}
          className={SEGMENT_CLASS[it.status]}
          style={{ flexGrow: it.count }}
        />
      ))}
    </span>
  );
};

export default RequirementStatusBar;

const SEGMENT_CLASS: Record<RequirementStatus, string> = {
  verified: "bg-success",
  failing: "bg-danger",
  in_development: "bg-primary",
  covered: "bg-muted-foreground/50",
  not_covered: "bg-warning",
  no_data: "bg-muted-foreground/25",
};
