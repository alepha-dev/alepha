import type { ResourceRailEntry, ResourceRailSubject } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";

export interface CodePullRequestRailSlotProps {
  entry: ResourceRailEntry;
  subject: ResourceRailSubject;
}

/**
 * One row another module registered on the pull request rail via core's
 * `ResourceRailRegistry` (#Q5445), such as Requirements' covered use cases
 * and requirements row.
 */
const CodePullRequestRailSlot = (props: CodePullRequestRailSlotProps) => {
  const { tr } = useI18n();
  const value = props.entry.useValue(props.subject);
  if (value === undefined) return null;
  const Icon = props.entry.icon;
  return (
    <div
      className="flex flex-col gap-1.5 border-t pt-3"
      data-testid={`pr-rail-slot-${props.entry.key}`}
    >
      <div className="text-muted-foreground flex items-center gap-1.5 text-xs font-medium">
        <Icon className="size-3.5 shrink-0" />
        <span>{tr(props.entry.labelKey as never)}</span>
      </div>
      <div>{value}</div>
    </div>
  );
};

export default CodePullRequestRailSlot;
