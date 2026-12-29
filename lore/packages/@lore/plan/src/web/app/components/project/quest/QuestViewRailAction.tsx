import {
  Button,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  cn,
} from "@alepha/ui";
import type { LucideIcon } from "lucide-react";

export interface QuestViewRailActionProps {
  icon: LucideIcon;
  label: string;
  /**
   * What the action does to the quest, in one sentence.
   */
  tooltip: string;
  onClick: () => void;
  disabled?: boolean;
  /**
   * The row that takes something away: its icon and label are both red.
   */
  danger?: boolean;
  testId?: string;
}

/**
 * One row of the quest rail's action list: a labelled button, and a tooltip
 * saying what it does (#Q6526), since Mark as draft, Put on hold and Shelve
 * all set a quest aside and their names do not say how they differ.
 *
 * The tooltip opens to the left, over the page, where it covers none of the
 * other rows. Under `md` the rail takes the whole width and leaves no left:
 * where a pointer hovers, the row is then as wide as its label, so the tooltip
 * flips to its right rather than under it, over the next rows. It opens on a disabled row too, which is when a reader most
 * wants to know what it is: `focusableWhenDisabled` renders `aria-disabled`,
 * since a native `disabled` button gets no pointer events (Base UI still
 * swallows the click), and the classes put back the pointer and the disabled
 * look, and stop the press-down nudge, as the DataTable's actions do
 * (#Q5264, #Q5295).
 */
const QuestViewRailAction = (props: QuestViewRailActionProps) => {
  const Icon = props.icon;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            variant="minimal"
            className={cn(
              "justify-start gap-3 aria-disabled:pointer-events-auto aria-disabled:cursor-not-allowed aria-disabled:opacity-50 aria-disabled:active:translate-y-0! [@media(hover:hover)]:max-md:self-start",
              props.danger
                ? "text-danger-text hover:text-danger-text"
                : "[&_svg]:text-muted-foreground",
            )}
            focusableWhenDisabled
            disabled={props.disabled}
            onClick={props.onClick}
            data-testid={props.testId}
          />
        }
      >
        <Icon className="size-4" />
        {props.label}
      </TooltipTrigger>
      <TooltipContent side="left">{props.tooltip}</TooltipContent>
    </Tooltip>
  );
};

export default QuestViewRailAction;
