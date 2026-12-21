import { cn, Tooltip, TooltipContent, TooltipTrigger } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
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
  /**
   * The settings page the cog leads to (#Q5762): a real link, so a middle
   * click, a Ctrl/Cmd click or "Open link in new tab" opens Settings in a
   * new tab, while a plain click navigates in place.
   */
  href: string;
}

/**
 * The Settings cog inside the project block (#Q5603): 16 px `Cog` in a 28 px
 * square beside the project title (32 px in the collapsed icon rail), pressed
 * while a settings route is open. An anchor (#Q5762): a plain click on it
 * while Settings is already open stays where it is.
 */
const ProjectSettingsButton = (props: ProjectSettingsButtonProps) => {
  const { tr } = useI18n();
  const label = tr("project.menu.settings");

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Link
            href={props.href}
            aria-label={label}
            aria-current={props.active ? "page" : undefined}
            data-testid="project-settings-button"
            // On a phone the cog swaps the sheet to the Settings nav
            // (#Q5603): following it must not close the sheet.
            data-sidebar-keep-open=""
            data-active={props.active || undefined}
            onClick={(event) => {
              // Already in Settings: a plain click is a no-op, as the
              // button's was. A modified or middle click still opens a tab.
              if (
                props.active &&
                event.button === 0 &&
                !event.metaKey &&
                !event.ctrlKey &&
                !event.shiftKey &&
                !event.altKey
              ) {
                event.preventDefault();
              }
            }}
            className={cn(
              "group/settings focus-visible:ring-ring/50 inline-flex shrink-0 items-center justify-center rounded-md transition-colors outline-none focus-visible:ring-2",
              props.collapsed ? "size-8" : "size-7",
              props.active
                ? "bg-muted text-foreground ring-foreground/8 shadow-sm ring-1 ring-inset"
                : "text-muted-foreground hover:bg-hover-weak hover:text-foreground",
            )}
          />
        }
      >
        {/* A small turn of the gear on hover or focus, none when motion is
            reduced. */}
        <Cog className="size-4 transition-transform duration-300 ease-out group-hover/settings:rotate-45 group-focus-visible/settings:rotate-45 motion-reduce:transition-none motion-reduce:group-hover/settings:rotate-0" />
      </TooltipTrigger>
      <TooltipContent side={props.collapsed ? "right" : "bottom"}>
        {label}
      </TooltipContent>
    </Tooltip>
  );
};

export default ProjectSettingsButton;
