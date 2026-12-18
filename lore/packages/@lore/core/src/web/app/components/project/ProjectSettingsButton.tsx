import { cn, Tooltip, TooltipContent, TooltipTrigger } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { Cog } from "lucide-react";

export interface ProjectSettingsButtonProps {
  /**
   * True while a settings route is active, giving the cog its pressed look
   * (#Q5603).
   */
  active: boolean;
  /**
   * True when rendered in the collapsed icon rail under the mode icons, where
   * it matches their 32 px size and opens its tooltip to the right.
   */
  collapsed?: boolean;
  onClick: () => void;
}

/**
 * The Settings cog inside the project block (#Q5603): 16 px `Cog` in a 28 px
 * square beside the project title (32 px in the collapsed icon rail), pressed
 * while a settings route is open.
 */
const ProjectSettingsButton = (props: ProjectSettingsButtonProps) => {
  const { tr } = useI18n();
  const label = tr("project.menu.settings");

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={label}
            aria-pressed={props.active}
            data-testid="project-settings-button"
            data-active={props.active || undefined}
            onClick={props.onClick}
            className={cn(
              "focus-visible:ring-ring/50 inline-flex shrink-0 items-center justify-center rounded-md transition-colors outline-none focus-visible:ring-2",
              props.collapsed ? "size-8" : "size-7",
              props.active
                ? "bg-muted text-foreground ring-foreground/8 shadow-sm ring-1 ring-inset"
                : "text-muted-foreground hover:bg-hover-weak hover:text-foreground",
            )}
          />
        }
      >
        <Cog className="size-4" />
      </TooltipTrigger>
      <TooltipContent side={props.collapsed ? "right" : "bottom"}>
        {label}
      </TooltipContent>
    </Tooltip>
  );
};

export default ProjectSettingsButton;
