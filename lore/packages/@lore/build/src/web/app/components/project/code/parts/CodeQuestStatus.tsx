import { cn } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import {
  Circle,
  CircleCheck,
  CircleDashed,
  CircleDotDashed,
  CirclePause,
  CircleSlash,
  Eye,
  type LucideIcon,
  PlaneLanding,
} from "lucide-react";

export interface CodeQuestStatusProps {
  status: string;
  className?: string;
}

/**
 * A quest's or an epic's status as one glyph, the family Plan draws it with.
 * Build may not import Plan, and an unknown status is a plain circle.
 */
const CodeQuestStatus = (props: CodeQuestStatusProps) => {
  const { tr } = useI18n();
  const known = Object.hasOwn(STATUS, props.status)
    ? STATUS[props.status]!
    : STATUS.todo!;
  const label = tr(known.labelKey, { default: known.label });
  return (
    <known.icon
      role="img"
      aria-label={label}
      className={cn("size-3.5 shrink-0", known.className, props.className)}
    />
  );
};

export default CodeQuestStatus;

const STATUS: Record<
  string,
  { icon: LucideIcon; className: string; labelKey: string; label: string }
> = {
  draft: {
    icon: CircleDashed,
    className: "text-muted-foreground",
    labelKey: "quest.status.draft",
    label: "Draft",
  },
  todo: {
    icon: Circle,
    className: "text-muted-foreground",
    labelKey: "quest.status.todo",
    label: "To do",
  },
  ready: {
    icon: Circle,
    className: "text-muted-foreground",
    labelKey: "quest.status.todo",
    label: "To do",
  },
  in_progress: {
    icon: CircleDotDashed,
    className: "text-primary",
    labelKey: "quest.status.inProgress",
    label: "In progress",
  },
  on_hold: {
    icon: CirclePause,
    className: "text-danger-text",
    labelKey: "quest.status.onHold",
    label: "On hold",
  },
  review: {
    icon: Eye,
    className: "text-warning-text",
    labelKey: "quest.status.review",
    label: "Review",
  },
  landing: {
    icon: PlaneLanding,
    className: "text-[var(--fi-cyan)]",
    labelKey: "quest.status.landing",
    label: "Landing",
  },
  completed: {
    icon: CircleCheck,
    className: "text-success-text",
    labelKey: "quest.status.completed",
    label: "Completed",
  },
  shelved: {
    icon: CircleSlash,
    className: "text-muted-foreground",
    labelKey: "quest.status.shelved",
    label: "Shelved",
  },
};
