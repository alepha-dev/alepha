import {
  Button,
  cn,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@alepha/ui";
import type { LucideIcon } from "lucide-react";

export interface CodeIconButtonProps {
  icon: LucideIcon;
  label: string;
  /**
   * Set for a toggle: whether it is on.
   */
  pressed?: boolean;
  onClick: () => void;
  className?: string;
  "data-testid"?: string;
}

/**
 * A small icon button of a Code toolbar, named by its tooltip.
 */
const CodeIconButton = (props: CodeIconButtonProps) => (
  <Tooltip>
    <TooltipTrigger
      render={
        <Button
          size="icon-sm"
          variant="minimal"
          aria-label={props.label}
          aria-pressed={props.pressed}
          data-testid={props["data-testid"]}
          className={cn(
            props.pressed ? "bg-hover text-primary" : "text-muted-foreground",
            props.className,
          )}
          onClick={props.onClick}
        />
      }
    >
      <props.icon />
    </TooltipTrigger>
    <TooltipContent>{props.label}</TooltipContent>
  </Tooltip>
);

export default CodeIconButton;
