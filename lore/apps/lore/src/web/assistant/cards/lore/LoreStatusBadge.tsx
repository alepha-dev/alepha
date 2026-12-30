import { Badge, cn } from "@alepha/ui";
import {
  QUEST_STATUS_ICON,
  QUEST_STATUS_LABEL_KEYS,
  QUEST_STATUS_TONE,
} from "@lore/plan/web";
import { useI18n } from "alepha/react/i18n";

export interface LoreStatusBadgeProps {
  status: string;
  /**
   * Its glyph alone, named for a pointer and a screen reader.
   */
  bare?: boolean;
  testId?: string;
  className?: string;
}

/**
 * A quest's status in a card, the chip the Quests list draws. One this page
 * does not know reads as it is.
 */
const LoreStatusBadge = (props: LoreStatusBadgeProps) => {
  const { tr } = useI18n();
  const known = props.status in QUEST_STATUS_LABEL_KEYS;
  const status = props.status as keyof typeof QUEST_STATUS_LABEL_KEYS;
  const Icon = known ? QUEST_STATUS_ICON[status] : undefined;
  const label = known ? tr(QUEST_STATUS_LABEL_KEYS[status]) : props.status;
  return (
    <Badge
      variant="tint"
      tone={known ? QUEST_STATUS_TONE[status] : "neutral"}
      data-testid={props.testId ?? "lore-status"}
      data-status={props.status}
      className={cn(props.bare && "size-5 px-0", props.className)}
      {...(props.bare ? { title: label } : {})}
    >
      {Icon && <Icon aria-hidden="true" />}
      {props.bare ? <span className="sr-only">{label}</span> : label}
    </Badge>
  );
};

export default LoreStatusBadge;
