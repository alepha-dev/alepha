import { cn } from "@alepha/ui";
import { QUEST_PRIORITY_ICONS, QUEST_PRIORITY_TEXT } from "@lore/plan/web";

export interface LorePriorityProps {
  priority: string;
  /**
   * Its glyph alone.
   */
  bare?: boolean;
}

/**
 * A quest's priority in a card: the Quests list's arrow and its word.
 */
const LorePriority = (props: LorePriorityProps) => {
  const priority = props.priority as keyof typeof QUEST_PRIORITY_ICONS;
  const Icon = QUEST_PRIORITY_ICONS[priority];
  return (
    <span
      data-testid="lore-priority"
      title={props.bare ? props.priority : undefined}
      className="inline-flex shrink-0 items-center gap-1 capitalize"
    >
      {Icon && (
        <Icon
          aria-hidden="true"
          className={cn("size-3.5 shrink-0", QUEST_PRIORITY_TEXT[priority])}
        />
      )}
      {props.bare ? (
        <span className="sr-only">{props.priority}</span>
      ) : (
        props.priority
      )}
    </span>
  );
};

export default LorePriority;
