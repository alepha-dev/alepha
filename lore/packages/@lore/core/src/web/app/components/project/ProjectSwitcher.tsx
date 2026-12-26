import {
  DropdownMenu,
  DropdownMenuTrigger,
  useIsMobile,
  useSidebar,
} from "@alepha/ui";
import { useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { ChevronsUpDown } from "lucide-react";
import { type ReactNode, useState } from "react";

import { currentProjectAtom } from "../../atoms/currentProjectAtom.ts";
import { ProjectIcon } from "../shared/ProjectIcon.tsx";
import { ProjectCardDialog } from "./ProjectCardDialog.tsx";
import { ProjectRailCard } from "./ProjectRailCard.tsx";
import ProjectSettingsButton from "./ProjectSettingsButton.tsx";
import ProjectSwitcherMenu from "./ProjectSwitcherMenu.tsx";

export interface ProjectSwitcherProps {
  /**
   * Optional small muted subtitle rendered below the project title (e.g.
   * latest released version, #Q5709).
   */
  subtitle?: ReactNode;
  /**
   * Optional mode switch rendered underneath the project title inside the
   * same frame (#Q5577).
   */
  modeSwitch?: ReactNode;
  /**
   * Whether a settings route is currently active, lighting the cog button
   * (#Q5603).
   */
  settingsActive?: boolean;
  /**
   * Where the cog in the project block leads, Settings mode (#Q5603): a link
   * (#Q5762), absent when the rank sees no settings.
   */
  settingsHref?: string;
}

/**
 * The top project block of the sidebar (#Q5577).
 *
 * One frame holding the project's icon and name, and — when two or more
 * sidebar modes are offered — the neutral frameless mode switch beneath it.
 *
 * On desktop the project's icon and name are one unstyled button opening the
 * project card (#Q4834, back with #Q5785): switching projects is the rail's
 * job there (#Q3374). Collapsed to the icon rail, the icon alone opens the
 * same card. On a phone, where the rail is
 * hidden (`useIsMobile` breaks at 768px, the rail's `md`), the title row stays
 * the project dropdown trigger inside the same frame, on the menu the header's
 * icon opens too (`ProjectSwitcherHeaderIcon`, #Q6374).
 *
 * ⚠️ One or the other, never both hidden by CSS: two copies of the title
 * would make every `getByText(title)` in the e2e suite ambiguous.
 */
const ProjectSwitcher = (props: ProjectSwitcherProps) => {
  const { tr } = useI18n();
  const [project] = useStore(currentProjectAtom);
  const isMobile = useIsMobile();
  const { state } = useSidebar();
  const collapsed = !isMobile && state === "collapsed";
  const [card, setCard] = useState(false);

  if (!project) {
    return null;
  }

  const frameClassName =
    "border-sidebar-border/80 bg-card/65 flex flex-col gap-1 rounded-lg border p-1 transition-[padding,background-color,border-color] group-data-[collapsible=icon]:items-center group-data-[collapsible=icon]:border-transparent group-data-[collapsible=icon]:bg-transparent group-data-[collapsible=icon]:p-0 dark:bg-white/[0.03]";

  if (!isMobile) {
    return (
      <div data-slot="project-block" className={frameClassName}>
        <div
          data-testid="project-title"
          className="flex h-10 min-w-0 items-center justify-between gap-1 px-1 group-data-[collapsible=icon]:h-8 group-data-[collapsible=icon]:w-8 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:overflow-hidden group-data-[collapsible=icon]:px-0"
        >
          {/* The trigger draws nothing of its own at rest (#Q5785): the
              block keeps its design, and only the cursor and the focus ring
              tell it is a button. The ring is inset: collapsed, the row is
              the icon's size and clips anything drawn outside it. Its name
              starts with the project's, the words on screen (WCAG 2.5.3). */}
          <button
            type="button"
            data-testid="project-card-trigger"
            aria-haspopup="dialog"
            aria-label={tr("project.card.open", { args: [project.title] })}
            onClick={() => setCard(true)}
            className="focus-visible:ring-ring/50 min-w-0 cursor-pointer rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-inset"
          >
            <ProjectRailCard
              compact
              project={project}
              title={<span className="font-semibold">{project.title}</span>}
              subtitle={props.subtitle}
            />
          </button>
          <ProjectCardDialog
            project={project}
            open={card}
            onOpenChange={setCard}
          />
          {!collapsed && props.settingsHref && (
            <ProjectSettingsButton
              active={Boolean(props.settingsActive)}
              href={props.settingsHref}
            />
          )}
        </div>
        {props.modeSwitch}
        {collapsed && props.settingsHref && (
          <ProjectSettingsButton
            active={Boolean(props.settingsActive)}
            collapsed
            href={props.settingsHref}
          />
        )}
      </div>
    );
  }

  return (
    <div data-slot="project-block" className={frameClassName}>
      <div className="flex min-w-0 items-center gap-1 pe-1">
        <DropdownMenu>
          <DropdownMenuTrigger
            data-testid="project-switcher"
            render={
              <button
                type="button"
                className="hover:bg-hover-weak text-foreground focus-visible:ring-ring/50 flex h-10 min-w-0 flex-1 items-center gap-2.5 rounded-md px-1 text-left transition-colors outline-none focus-visible:ring-2"
              />
            }
          >
            <ProjectIcon
              fileId={project.icon}
              title={project.title}
              seed={project.slug}
              className="size-8 shrink-0 rounded-lg"
            />
            <div className="grid min-w-0 flex-1 text-left text-sm leading-tight">
              <span className="truncate font-semibold">{project.title}</span>
              {props.subtitle && (
                <span
                  data-testid="project-switcher-subtitle"
                  className="text-muted-foreground truncate text-xs leading-tight"
                >
                  {props.subtitle}
                </span>
              )}
            </div>
            <ChevronsUpDown className="text-muted-foreground ml-auto size-4 shrink-0" />
          </DropdownMenuTrigger>
          <ProjectSwitcherMenu project={project} />
        </DropdownMenu>
        {props.settingsHref && (
          <ProjectSettingsButton
            active={Boolean(props.settingsActive)}
            href={props.settingsHref}
          />
        )}
      </div>
      {props.modeSwitch}
    </div>
  );
};

export default ProjectSwitcher;
