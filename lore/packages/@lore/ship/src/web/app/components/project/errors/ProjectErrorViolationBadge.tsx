import { Badge } from "@alepha/ui";
import type { I18n } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { Gauge } from "lucide-react";

export interface ProjectErrorViolationBadgeProps {
  /**
   * The rule crossed (`db.repeated-query`), shown as the badge's title.
   */
  rule: string;
}

/**
 * Marks a group that is a runtime rule violation rather than a crash: a
 * slow statement, a query run in a loop, a slow request. The shared tint
 * Badge, like the origin's.
 */
const ProjectErrorViolationBadge = (props: ProjectErrorViolationBadgeProps) => {
  const { tr } = useI18n<I18n, "en">();
  return (
    <Badge
      variant="tint"
      tone="amber"
      title={props.rule}
      data-testid="error-violation"
    >
      <Gauge className="size-3" />
      {tr("errors.violation.badge")}
    </Badge>
  );
};

export default ProjectErrorViolationBadge;
