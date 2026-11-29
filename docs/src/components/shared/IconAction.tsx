import { Button, Tooltip, TooltipContent, TooltipTrigger } from "@alepha/ui";
import type { ReactNode } from "react";

export interface IconActionProps {
  /** The accessible name, also shown as the tooltip. */
  label: string;
  children: ReactNode;
  onClick?: () => void;
  /** Makes the action a link: an app path routes, a URL opens a new tab. */
  href?: string;
  className?: string;
}

/**
 * An icon-only header action: a minimal `Button` whose label is its tooltip.
 * Every icon in the site's header goes through here, so they share one size,
 * one hover and one focus ring with the apps.
 */
const IconAction = (props: IconActionProps) => {
  const external = props.href?.startsWith("http") ?? false;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="minimal"
            size="icon"
            aria-label={props.label}
            onClick={props.onClick}
            className={props.className}
            href={props.href}
            target={external ? "_blank" : undefined}
          />
        }
      >
        {props.children}
      </TooltipTrigger>
      <TooltipContent side="bottom">{props.label}</TooltipContent>
    </Tooltip>
  );
};

export default IconAction;
