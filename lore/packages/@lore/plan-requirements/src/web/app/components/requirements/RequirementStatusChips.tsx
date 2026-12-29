import { Badge } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { FileWarning } from "lucide-react";

import type { RequirementResource } from "../../../../api/schemas/requirementResourceSchema.ts";
import RequirementStatusBadge from "./RequirementStatusBadge.tsx";

export interface RequirementStatusChipsProps {
  requirement: Pick<RequirementResource, "status" | "sourceChanged">;
}

/**
 * A requirement's computed status, with the Source changed chip beside it
 * (#E153).
 */
const RequirementStatusChips = (props: RequirementStatusChipsProps) => {
  const { tr } = useI18n();
  return (
    <span className="flex flex-wrap gap-1">
      <RequirementStatusBadge status={props.requirement.status} />
      {props.requirement.sourceChanged ? (
        <Badge variant="tint" tone="warning" data-testid="source-changed">
          <FileWarning className="size-3" />
          {tr("requirements.requirement.sourceChanged")}
        </Badge>
      ) : null}
    </span>
  );
};

export default RequirementStatusChips;
