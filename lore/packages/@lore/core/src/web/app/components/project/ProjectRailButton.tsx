import { Tooltip, TooltipContent, TooltipTrigger, cn } from "@alepha/ui";
import { Link } from "alepha/react/router";
import type { ReactNode } from "react";

export interface ProjectRailButtonProps {
  label: string;
  testId: string;
  href?: string;
  onClick?: () => void;
  children: ReactNode;
}

/**
 * A round icon button with a tooltip: Home, New project, All projects. A link
 * with an `href`, a button with an `onClick` (All projects opens the account
 * dialog, which has no URL). With neither it is drawn disabled (New project
 * once the quota is reached), its tooltip saying why.
 */
const ProjectRailButton = (props: ProjectRailButtonProps) => {
  const className =
    "bg-background text-muted-foreground flex size-10 shrink-0 items-center justify-center rounded-2xl border transition-[border-radius,color] duration-150";
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          props.href ? (
            <Link
              href={props.href}
              aria-label={props.label}
              data-testid={props.testId}
              className={cn(
                className,
                "hover:text-foreground hover:rounded-xl",
              )}
            />
          ) : props.onClick ? (
            <button
              type="button"
              onClick={props.onClick}
              aria-label={props.label}
              data-testid={props.testId}
              className={cn(
                className,
                "hover:text-foreground hover:rounded-xl",
              )}
            />
          ) : (
            <span
              role="link"
              aria-label={props.label}
              aria-disabled
              data-testid={props.testId}
              className={cn(className, "cursor-not-allowed opacity-50")}
            />
          )
        }
      >
        {props.children}
      </TooltipTrigger>
      <TooltipContent side="right">{props.label}</TooltipContent>
    </Tooltip>
  );
};

export default ProjectRailButton;
